import type { RequestHandler } from 'express';
import type { Database } from '@twiggy/db';
import { orderId, type DeliveryEvent } from '@twiggy/contracts/commerce';
import type { createAuth } from '../identity.ts';

// A notification is only a wake-up. Subscribe before reading, then use the
// committed event log for both initial state and subsequent deliveries.
export function channel(db: Database, topic: 'twiggy_group'|'twiggy_order' = 'twiggy_order') {
  type Subscription = { wake: () => void; close: () => void };
  const groups = new Map<string, Set<Subscription>>();
  let listener: ReturnType<typeof listen> | undefined;
  async function listen() {
    const client = await db.pool.connect();
    function lost() {
      for (const group of groups.values()) for (const sub of group) sub.close();
    }
    client.on('error', lost);
    client.on('end', lost);
    client.on('notification', ({ payload }) => {
      if (payload) groups.get(payload)?.forEach(s => s.wake());
    });
    try {
      await client.query('LISTEN ' + topic);
      return () => {
        client.off('end', lost);
        client.off('error', lost);
        client.release(true);
      };
    } catch (error) {
      client.off('end', lost);
      client.release(true);
      throw error;
    }
  }
  return (owner: string, sub: Subscription) => {
    const group = groups.get(owner) ?? new Set();
    groups.set(owner, group);
    group.add(sub);
    const ready = listener ??= listen();
    return { ready, remove() {
      group.delete(sub);
      if (!group.size) groups.delete(owner);
      if (!groups.size && listener === ready) {
        listener = undefined;
        void ready.then(release => release(), () => {});
      }
    } };
  };
}

export function streamOrders(db: Database, identify: ReturnType<typeof createAuth>['identify']): RequestHandler {
  const subscribe = channel(db);
  return async (req, res) => {
    const actor = await identify(req, res);
    if (!actor || (req.get('X-Twiggy-Owner') && req.get('X-Twiggy-Owner') !== actor.id)) {
      return res.status(401).end();
    }
    const owner = actor.id;
    const filter = orderId.optional().safeParse(req.query.order_id);
    if (!filter.success) return res.status(400).end();
    if (filter.data && !(await db.pool.query(
      'SELECT 1 FROM orders WHERE id=$1 AND owner_id=$2', [filter.data,owner])).rowCount) {
      return res.status(404).end();
    }
    if (res.destroyed) return;
    let busy = true;
    let dirty = false;
    let first = true;
    let closed = false;
    let heartbeat: NodeJS.Timeout | undefined;
    const cursor = req.get('Last-Event-ID') ?? '';
    const seen = new Set<string>();
    const sub = subscribe(owner, { wake, close });
    function close() {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      sub.remove();
      if (!res.destroyed) res.end();
    }
    res.on('close', close);
    function send(type: string, events: DeliveryEvent[]) {
      const id = events.at(-1)?.id;
      const writable = res.write((id ? 'id: ' + id + '\n' : '') +
        'event: ' + type + '\ndata: ' + JSON.stringify(events) + '\n\n');
      // A stalled reader reconnects from durable storage instead of buffering without bound.
      if (!writable && !first) close();
    }
    function wake() {
      dirty = true;
      if (!busy && !closed) void flush();
    }
    async function flush() {
      busy = true;
      try {
        do {
          dirty = false;
          const { rows } = await db.pool.query<DeliveryEvent>(`
            SELECT e.id::text, e.order_id, e.status, e.occurred_at
            FROM orders o JOIN order_events e ON e.order_id=o.id
            WHERE o.owner_id=$1 AND ($2::uuid IS NULL OR o.id=$2)
            ORDER BY e.id`, [owner, filter.data]);
          if (closed) return;
          if ((await identify(req,res))?.id !== owner || closed) return close();
          // Sequence allocation can precede commit in other transactions.
          // Deduplicate by exact event ID, never a global high-water mark.
          const fresh = rows.filter(e => !seen.has(e.id));
          for (const e of fresh) seen.add(e.id);
          if (first) {
            const split = rows.findIndex(e => e.id === cursor);
            send('snapshot', split < 0 ? rows : rows.slice(0,split+1));
            if (split >= 0 && split+1 < rows.length) send('update', rows.slice(split+1));
            first = false;
          } else if (fresh.length) send('update', fresh);
          else if (!res.write(': keep-alive\n\n')) close();
        } while (dirty && !closed);
      } catch { close(); }
      finally { busy = false; }
    }
    try {
      await sub.ready;
      if (closed) return;
      res.set({ 'Content-Type':'text/event-stream', 'Cache-Control':'no-store, no-transform', 'X-Accel-Buffering':'no' });
      heartbeat = setInterval(async () => {
        if (busy || closed) return;
        try {
          const valid = (await identify(req,res))?.id === owner;
          if (!closed && (!valid || !res.write(': keep-alive\n\n'))) close();
        } catch { close(); }
      }, 10000);
      await flush();
    } catch { close(); }
  };
}

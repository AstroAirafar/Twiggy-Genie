import { transaction, type Database, type Connection } from '@twiggy/db';

const sequence = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
type Active = typeof sequence[number];
export type Schedule = {
  id: string; status: Active | 'CANCELLED'; next_status_at: Date | null; step_ms: number;
};

export async function recordEvent(db: Connection, orderId: string, status: Schedule['status'], at: Date) {
  await db.query('INSERT INTO order_events(order_id,status,occurred_at) VALUES ($1,$2,$3)', [orderId, status, at]);
  // PostgreSQL delivers NOTIFY only on commit, coalescing repeated owner hints.
  await db.query("SELECT pg_notify('twiggy_order', owner_id::text) FROM orders WHERE id=$1", [orderId]);
}

// Caller holds the order lock. Replay each elapsed step at its scheduled time.
export async function catchUp(db: Connection, order: Schedule, now: Date) {
  let { next_status_at: due, status } = order;
  if (!due || status === 'CANCELLED' || due > now) return status;
  while (due && due <= now) {
    const index: number = sequence.indexOf(status) + 1;
    status = sequence[index]!;
    await recordEvent(db, order.id, status, due);
    due = status === 'DELIVERED' ? null : new Date(due.getTime() + order.step_ms);
  }
  await db.query('UPDATE orders SET status=$2, next_status_at=$3 WHERE id=$1', [order.id, status, due]);
  return status;
}

export function advanceOrders(db: Database, at?: Date) {
  return transaction(db.pool, async client => {
    const { rows } = await client.query<Schedule & { cutoff: Date }>(`
      SELECT id, status, next_status_at, step_ms, COALESCE($1::timestamptz, now()) AS cutoff
      FROM orders WHERE next_status_at <= COALESCE($1::timestamptz, now())
      ORDER BY next_status_at FOR UPDATE SKIP LOCKED
    `, [at]);
    for (const order of rows) await catchUp(client, order, order.cutoff);
    return rows.length;
  });
}

export function startSimulator(db: Database, stepMs: number) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  async function tick() {
    try {
      await advanceOrders(db);
    } catch {
      if (!stopped) console.error('Order simulator could not advance pending orders. Retrying.');
    }
    if (!stopped) timer = setTimeout(tick, Math.min(1000, stepMs));
  }
  void tick();
  return () => { stopped = true; clearTimeout(timer); };
}

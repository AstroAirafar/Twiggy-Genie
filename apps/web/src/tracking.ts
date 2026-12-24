import { createContext, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { DeliveryEvent } from '@twiggy/contracts/commerce';
import type { Order } from '@twiggy/contracts/genie';

type Events = Record<string,Order['events']>;
type Live = { owner?: string; orders: Events; connection:'connecting'|'live'|'retrying'; refresh:number };
const initial: Live = { orders:{}, connection:'connecting', refresh:0 };
export const Tracking = createContext(initial);

function ordered(events: Order['events']) {
  const unique = new Map(events.map(e => [e.id,e]));
  return [...unique.values()].sort((a,b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1);
}

export function combine(previous: Events, rows: DeliveryEvent[]) {
  const next = { ...previous };
  for (const {order_id, ...event} of rows) {
    next[order_id] = ordered([...(next[order_id] ?? []),event]);
  }
  return next;
}

export function currentOrder(order: Order, live: Events): Order {
  const received = live[order.order_id];
  if (!received) return order;
  const events = ordered([...order.events,...received]);
  return { ...order, events, status:events.at(-1)!.status };
}

// One abortable, cookie-authenticated connection per page, independent of chat turns.
export function useTracking(owner?: string) {
  const client = useQueryClient();
  const [live, set] = useState(initial);
  useEffect(() => {
    set({ ...initial,owner });
    if (!owner) return;
    let stopped = false;
    let cursor = '';
    let backoff = 500;
    let retry: number | undefined;
    let current: AbortController | undefined;
    let watchdog: number | undefined;
    const pause = () => {
      window.clearTimeout(retry);
      current?.abort();
      set(old => ({ ...old, connection:'retrying' }));
    };
    async function connect() {
      window.clearTimeout(retry);
      if (stopped || current && !current.signal.aborted) return;
      const controller = current = new AbortController();
      const guard = () => {
        window.clearTimeout(watchdog);
        watchdog = window.setTimeout(() => controller.abort(),30000);
      };
      try {
        guard();
        const res = await fetch('/api/orders/stream', { signal:controller.signal,
          headers:{ 'X-Twiggy-Owner':owner!, ...(cursor ? {'Last-Event-ID':cursor} : {}) } });
        if (res.status === 401) {
          if (!stopped) void client.invalidateQueries({queryKey:['session']});
          return;
        }
        if (!res.ok || !res.body) throw new Error('Stream unavailable');
        const stream = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = '';
        while (!stopped) {
          const {value,done} = await stream.read();
          if (done || controller.signal.aborted) break;
          guard();
          const frames = (buffer+value).split('\n\n');
          buffer = frames.pop()!;
          for (const frame of frames) {
            const data = /^data: (.+)$/m.exec(frame)?.[1];
            if (!data) continue;
            const rows: DeliveryEvent[] = JSON.parse(data);
            const sync = frame.includes('event: snapshot') || rows.some(e => e.status === 'PLACED');
            cursor = /^id: (\d+)$/m.exec(frame)?.[1] ?? cursor;
            backoff = 500;
            set(prev => ({ owner, orders:combine(prev.orders,rows), connection:'live',
              refresh:prev.refresh + Number(sync) }));
            if (sync) void client.invalidateQueries({queryKey:['commerce',owner]});
          }
        }
      } catch { /* Recover from the persisted event stream, never replay a mutation. */ }
      finally {
        controller.abort();
        if (!stopped && current === controller) {
          window.clearTimeout(watchdog);
          pause();
          if (navigator.onLine) retry = window.setTimeout(connect,backoff);
          backoff = Math.min(10000,backoff*2);
        }
      }
    }
    void connect();
    window.addEventListener('offline',pause);
    window.addEventListener('online',connect);
    return () => {
      stopped = true;
      window.clearTimeout(retry);
      window.clearTimeout(watchdog);
      current?.abort();
      window.removeEventListener('offline',pause);
      window.removeEventListener('online',connect);
    };
  }, [owner,client]);
  return owner && live.owner === owner ? live : initial;
}

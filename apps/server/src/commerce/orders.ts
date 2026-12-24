import { orderResult, type Cart } from '@twiggy/contracts/commerce';
import { transaction, type Connection, type Database } from '@twiggy/db';
import { CommerceError } from './rules.ts';
import { catchUp, recordEvent, type Schedule } from './simulator.ts';

export async function createOrder(db: Connection, owner: string, confirmation: string, cart: Cart, stepMs: number) {
  const { rows } = await db.query<{ id: string; placed_at: Date }>(`
    WITH stamp AS (SELECT date_trunc('milliseconds',clock_timestamp()) AS t)
    INSERT INTO orders(owner_id, confirmation_id, destination, total, eta_minutes, step_ms, placed_at, next_status_at)
    SELECT $1,$2,$3,$4,$5,$6,t,t + $6::int * interval '1 millisecond' FROM stamp
    RETURNING id,placed_at`, [owner, confirmation, cart.destination, cart.total, cart.eta_minutes, stepMs]);
  const order = rows[0]!;
  await db.query(`
    INSERT INTO order_items(order_id,line_id,position,dish_id,restaurant_id,dish_name,restaurant_name,
                            quantity,unit_price,eta_minutes)
    SELECT $1,line_id,position,dish_id,restaurant_id,dish_name,restaurant_name,quantity,unit_price,eta_minutes
    FROM jsonb_to_recordset($2) AS i(line_id uuid,position int,dish_id text,restaurant_id text,dish_name text,
                                    restaurant_name text,quantity int,unit_price int,eta_minutes int)
  `, [order.id, JSON.stringify(cart.items.map((item, position) => ({ ...item, position })))]);
  await recordEvent(db, order.id, 'PLACED', order.placed_at);
  return order.id;
}

export async function orderHistory(db: Connection, owner: string, orderId?: string) {
  const { rows } = await db.query(`
    SELECT o.id AS order_id, o.status, o.total::float8 AS total, o.destination, o.eta_minutes, o.placed_at,
      (SELECT jsonb_agg((to_jsonb(i) - 'position' - 'order_id') ||
          jsonb_build_object('line_total', i.unit_price::bigint * i.quantity) ORDER BY i.position)
        FROM order_items i WHERE i.order_id=o.id) AS items,
      (SELECT jsonb_agg(jsonb_build_object('id',e.id::text,'status',e.status,'occurred_at',e.occurred_at)
          ORDER BY e.id) FROM order_events e WHERE e.order_id=o.id) AS events
    FROM orders o WHERE o.owner_id=$1 AND ($2::uuid IS NULL OR o.id=$2)
    ORDER BY o.placed_at DESC, o.id DESC
  `, [owner, orderId]);
  return rows.map(row => orderResult.parse({
    ...row, currency: 'INR', placed_at: row.placed_at.toISOString(),
    events: row.events.map((e: { occurred_at: string }) => ({ ...e, occurred_at: new Date(e.occurred_at).toISOString() })),
  }));
}

function missing() {
  return new CommerceError('ORDER_NOT_FOUND', 'Order not found.', 404);
}

export async function trackOrder(db: Connection, owner: string, orderId: string) {
  const [order] = await orderHistory(db, owner, orderId);
  if (!order) throw missing();
  return order;
}

export function cancelOrder(db: Database, owner: string, orderId: string) {
  return transaction(db.pool, async client => {
    const { rows } = await client.query<Schedule>(`
      SELECT id,status,next_status_at,step_ms FROM orders WHERE owner_id=$1 AND id=$2 FOR UPDATE
    `, [owner, orderId]);
    if (!rows[0]) throw missing();
    const now: Date = (await client.query(
      'SELECT GREATEST(clock_timestamp(),max(occurred_at)) AS t FROM order_events WHERE order_id=$1', [orderId],
    )).rows[0].t;
    const status = await catchUp(client, rows[0], now);
    if (status !== 'CANCELLED' && status !== 'DELIVERED') {
      await client.query("UPDATE orders SET status='CANCELLED', next_status_at=NULL WHERE id=$1", [orderId]);
      await recordEvent(client, orderId, 'CANCELLED', now);
    }
    return trackOrder(client, owner, orderId);
  });
}

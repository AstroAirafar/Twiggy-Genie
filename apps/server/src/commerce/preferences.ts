import type { Connection } from '@twiggy/db';
import type { Order } from '@twiggy/contracts/genie';

type Item = Pick<Order['items'][number], 'dish_id'|'dish_name'|'restaurant_id'|'restaurant_name'|'quantity'>;
export type Meal = { id: string; delivered: Date; items: Item[] };
export type Ranked = Meal & { count: number; key: string };

// The event uniqueness constraint gives exactly one delivery time per completed order.
// Project only the fields needed for recall. No destinations, prices or approvals.
export async function delivered(db: Connection, owner: string): Promise<Meal[]> {
  const result = await db.query<Meal>(`
    SELECT o.id, e.occurred_at AS delivered,
      jsonb_agg(jsonb_build_object('dish_id',i.dish_id,'dish_name',i.dish_name,
        'quantity',i.quantity,'restaurant_id',i.restaurant_id,'restaurant_name',i.restaurant_name)
        ORDER BY i.position) AS items
    FROM orders o JOIN order_events e ON e.order_id=o.id AND e.status='DELIVERED'
      JOIN order_items i ON i.order_id=o.id
    LEFT JOIN meal_groups g ON g.order_id=o.id
    LEFT JOIN group_lines gl ON gl.group_id=g.id AND gl.id=i.line_id
    WHERE ((g.id IS NULL AND o.owner_id=$1) OR gl.actor=$1) AND o.status='DELIVERED'
    GROUP BY o.id, e.occurred_at ORDER BY delivered DESC, o.id`, [owner]);
  return result.rows;
}

export function rank(history: Meal[], by: 'meal'|'dish'|'venue' = 'meal', restaurant?: string) {
  const groups = new Map<string, Ranked>();
  for (const meal of history) {
    const items = meal.items.filter(i => !restaurant || restaurant === i.restaurant_id);
    if (!items.length) continue;
    const portions = new Map<string,Item[]>();
    if (by === 'meal') {
      const key = JSON.stringify(items.map(i => [i.restaurant_id,i.dish_id,i.quantity]).sort());
      portions.set(key,items);
    } else {
      for (const item of items) {
        const key = by === 'dish' ? item.dish_id : item.restaurant_id;
        portions.set(key,[...portions.get(key) ?? [], item]);
      }
    }
    for (const [key, lines] of portions) {
      const previous = groups.get(key);
      if (!previous || previous.delivered < meal.delivered ||
          (+previous.delivered === +meal.delivered && previous.id > meal.id)) {
        groups.set(key,{ ...meal, key, items:lines, count:(previous?.count ?? 0)+1 });
      } else previous.count++;
    }
  }
  return [...groups.values()].sort((a,b) =>
    b.count - a.count || +b.delivered - +a.delivered || a.key.localeCompare(b.key));
}

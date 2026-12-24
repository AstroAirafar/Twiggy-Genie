import { cartResult, type Cart, type CartEdit, type Filters } from '@twiggy/contracts/commerce';
import { transaction, type Database, type Connection } from '@twiggy/db';
import { lockDishes, matches } from './catalog.ts';
import { CommerceError, requireProfile } from './rules.ts';

type Header = { id: string; version: number; spend_limit: number | null; inclusive: boolean };
type Item = { id: string; dish_id: string; quantity: number };

export async function lockCart(db: Connection, owner: string) {
  await db.query('INSERT INTO carts(owner_id) VALUES ($1) ON CONFLICT (owner_id) DO NOTHING', [owner]);
  const { rows } = await db.query<Header>(
    'SELECT id, version, spend_limit, inclusive FROM carts WHERE owner_id=$1 FOR UPDATE', [owner],
  );
  const cart = rows[0]!;
  const profile = await requireProfile(db, owner, true);
  return { cart, profile };
}

type Locked = Awaited<ReturnType<typeof lockCart>>;

export async function priceCart(db: Connection, { cart, profile }: Locked, checks?: Filters) {
  const { rows } = await db.query<Item>(
    'SELECT id, dish_id, quantity FROM cart_items WHERE cart_id=$1 ORDER BY added_at, id', [cart.id],
  );
  return priceLines(db, cart, profile, rows, checks);
}

export async function priceLines(db: Connection, cart: Header, profile: Locked['profile'], rows: Item[], checks?: Filters) {
  const catalog = await lockDishes(db, rows.map(i => i.dish_id), profile);
  const items = rows.map(row => {
    const { restaurant, dish } = catalog.get(row.dish_id)!;
    if (checks && (restaurant.city !== profile.city || !matches(restaurant,dish,checks))) {
      throw new CommerceError('CONFLICT', dish.name + ' in the combined cart conflicts with this request.');
    }
    return {
      line_id: row.id, dish_id: dish.id, dish_name: dish.name, restaurant_id: restaurant.id,
      restaurant_name: restaurant.name, quantity: row.quantity, unit_price: dish.price,
      line_total: row.quantity * dish.price, eta_minutes: dish.eta_minutes, reasons: dish.reasons, veg_type: dish.veg_type, jain_friendly: dish.jain_friendly,
    };
  });
  const total = items.reduce((sum, item) => sum + item.line_total, 0);
  if (!Number.isSafeInteger(total)) throw new CommerceError('INVALID_TOTAL', 'Total exceeds numeric precision.');
  const { address, city, lat, lng, estimated, budget } = profile;
  return cartResult.parse({
    cart_id: cart.id, version: cart.version, profile_version: profile.version,
    destination: { address, city, lat, lng, estimated }, currency: 'INR', total, items,
    eta_minutes: Math.max(0, ...items.map(item => item.eta_minutes)),
    limit: cart.spend_limit === null ? null : { amount: cart.spend_limit, inclusive: cart.inclusive },
    default_budget: budget, budget_conflict: budget !== null && total > budget,
  });
}

export function checkCart(cart: Cart) {
  for (const line of cart.items) {
    const reason = line.reasons[0];
    if (reason === 'CLOSED') throw new CommerceError(reason, line.restaurant_name + ' is closed.');
    if (reason === 'DIET') throw new CommerceError(reason, line.dish_name + ' conflicts with your diet.');
    if (reason === 'ALLERGEN') throw new CommerceError(reason, line.dish_name + ' contains an excluded allergen.');
  }
  const { total, limit } = cart;
  if (cart.items.length && limit && (limit.inclusive ? total > limit.amount : total >= limit.amount)) {
    throw new CommerceError('LIMIT_EXCEEDED', 'The full cart exceeds the specified spending limit.');
  }
}

export function viewCart(db: Database, owner: string) {
  return transaction(db.pool, async client => priceCart(client, await lockCart(client, owner)));
}

export async function emptyCart(db: Connection, cartId: string) {
  await db.query('DELETE FROM cart_items WHERE cart_id=$1', [cartId]);
  await db.query('UPDATE carts SET version=version+1, spend_limit=NULL, inclusive=true WHERE id=$1', [cartId]);
}

async function insertItem(db: Connection, cartId: string, dishId: string, quantity: number) {
  const result = await db.query(`
    INSERT INTO cart_items(cart_id,dish_id,quantity) VALUES ($1,$2,$3)
    ON CONFLICT(cart_id,dish_id) DO UPDATE SET quantity=cart_items.quantity+EXCLUDED.quantity
    WHERE cart_items.quantity::bigint + EXCLUDED.quantity <= 2147483647
  `, [cartId, dishId, quantity]);
  if (!result.rowCount) throw new CommerceError('INVALID_QUANTITY', 'Quantity exceeds integer range.');
}

export function editCart(db: Database, owner: string, edit: CartEdit) {
  return transaction(db.pool, async client => {
    const locked = await lockCart(client, owner);
    const { cart } = locked;
    if ('cart_version' in edit && edit.cart_version !== undefined && edit.cart_version !== cart.version) {
      throw new CommerceError('STALE_CART', 'Reload the changed cart.');
    }
    if (edit.action === 'clear') {
      await emptyCart(client, cart.id);
      cart.spend_limit = null;
      cart.inclusive = true;
    } else {
      if ('dish_id' in edit) {
        const found = await client.query('SELECT id FROM dishes WHERE id=$1', [edit.dish_id]);
        if (!found.rowCount) throw new CommerceError('DISH_NOT_FOUND', 'Dish not found.', 404);
      }
      if (edit.action === 'meal') {
        const { profile } = locked;
        const live = await lockDishes(client, edit.items.map(i => i.dish_id), profile);
        for (const item of edit.items) {
          const current = live.get(item.dish_id);
          if (!current || edit.profile_version !== profile.version || current.restaurant.city !== profile.city ||
              current.restaurant.id !== item.restaurant_id || current.dish.price !== item.unit_price ||
              current.dish.eta_minutes !== item.eta_minutes) {
            throw new CommerceError('STALE_CART', 'Your menu or profile changed. Please check the meal again.');
          }
          await insertItem(client, cart.id, item.dish_id, item.quantity);
        }
      } else if (edit.action === 'add') {
        await insertItem(client, cart.id, edit.dish_id, edit.quantity);
      } else if ('line_id' in edit) {
        const line = await client.query<Item>(
          'SELECT id,dish_id,quantity FROM cart_items WHERE cart_id=$1 AND id=$2', [cart.id, edit.line_id],
        );
        const original = line.rows[0];
        if (!original) throw new CommerceError('LINE_NOT_FOUND', 'Cart item not found.', 404);
        if (edit.action === 'set') {
          await client.query('UPDATE cart_items SET quantity=$1 WHERE id=$2', [edit.quantity, original.id]);
        } else {
          await client.query('DELETE FROM cart_items WHERE id=$1', [original.id]);
          if (edit.action === 'replace') {
            await insertItem(client, cart.id, edit.dish_id, edit.quantity ?? original.quantity);
          }
        }
      }
      if ('limit' in edit && edit.limit !== undefined) {
        cart.spend_limit = edit.limit?.amount ?? null;
        cart.inclusive = edit.limit?.inclusive ?? true;
      }
      await client.query('UPDATE carts SET version=version+1, spend_limit=$2, inclusive=$3 WHERE id=$1',
        [cart.id, cart.spend_limit, cart.inclusive]);
    }
    cart.version++;
    const result = await priceCart(client, locked, edit.action === 'meal' ? edit.checks ?? {} : undefined);
    // Removing a stale line must remain possible even if other selections now conflict.
    if (edit.action !== 'remove' && edit.action !== 'clear') checkCart(result);
    return result;
  });
}

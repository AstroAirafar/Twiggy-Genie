import type { Profile } from '@twiggy/contracts';
import {
  dishResults, menuResult, restaurantResults, type Dish, type Filters, type MenuDish, type Restaurant,
} from '@twiggy/contracts/commerce';
import type { Connection } from '@twiggy/db';
import { assess, CommerceError, fitsDiet, requireProfile } from './rules.ts';

type Row = { restaurant: Restaurant; dish: Dish };

// Select structured catalog fields only. Free-text descriptions stay in PostgreSQL.
const joined = `SELECT to_jsonb(r) - 'description' AS restaurant, to_jsonb(d) AS dish
  FROM restaurants r JOIN dishes d ON d.restaurant_id = r.id`;

function normalize(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function matches(r: Restaurant, d: MenuDish, f: Filters) {
  const contains = (s: string, q: string) => {
    const term = normalize(q);
    return !!term && normalize(s).includes(term);
  };
  return (!f.query || [r.name, r.cuisine, d.name].some(v => contains(v, f.query!)))
    && (!f.restaurant_name || contains(r.name, f.restaurant_name))
    && (!f.dish_name || contains(d.name, f.dish_name))
    && (!f.cuisine || normalize(r.cuisine) === normalize(f.cuisine))
    && (f.price_band === undefined || r.price_band === f.price_band)
    && r.rating >= (f.min_restaurant_rating ?? 0) && d.rating >= (f.min_dish_rating ?? 0)
    && (f.veg_type === undefined || d.veg_type === f.veg_type)
    && (f.jain_friendly === undefined || d.jain_friendly === f.jain_friendly)
    && (!f.diet || fitsDiet(d, f.diet))
    && !d.allergens.some(a => f.exclude_allergens?.includes(a))
    && d.price >= (f.min_price ?? 0) && d.price <= (f.max_price ?? Infinity)
    && d.price < (f.under_price ?? Infinity)
    && (f.spice_level === undefined || d.spice_level === f.spice_level)
    && d.spice_level >= (f.min_spice ?? 0) && d.spice_level <= (f.max_spice ?? 5)
    && d.eta_minutes <= (f.max_eta_minutes ?? Infinity);
}

export async function findMatches(db: Connection, owner: string, f: Filters, destination?: Pick<import('@twiggy/contracts').Profile,'city'|'lat'|'lng'|'estimated'>) {
  const profile = { ...await requireProfile(db, owner), ...destination };
  const { rows } = await db.query<Row>(joined + `
    WHERE r.city = $1 AND r.is_open = $2 ORDER BY r.id, d.id`,
  [f.city ?? profile.city, f.is_open ?? true]);
  return rows.flatMap(({ restaurant, dish }) => {
    const item = assess(restaurant, dish, profile);
    if (item.reasons.some(reason => reason !== 'CLOSED') || !matches(restaurant, item, f)) return [];
    return [{ restaurant, dish: item, estimated: profile.estimated }];
  });
}

export async function searchRestaurants(db: Connection, owner: string, filters: Filters) {
  const rows = await findMatches(db, owner, filters);
  const venues = new Map<string, { restaurant: Restaurant; dishes: MenuDish[]; estimated: boolean }>();
  for (const { restaurant, dish, estimated } of rows) {
    const group = venues.get(restaurant.id) ?? { restaurant, dishes: [], estimated };
    group.dishes.push(dish);
    venues.set(restaurant.id, group);
  }
  return restaurantResults.parse({ restaurants: [...venues.values()] });
}

export async function searchDishes(db: Connection, owner: string, filters: Filters) {
  return dishResults.parse({ dishes: await findMatches(db, owner, filters) });
}

export async function getMenu(db: Connection, owner: string, restaurantId: string, filters: Filters = {}) {
  const profile = await requireProfile(db, owner);
  const { rows } = await db.query<Row>(joined + ' WHERE r.id=$1 ORDER BY d.id', [restaurantId]);
  if (!rows[0]) throw new CommerceError('RESTAURANT_NOT_FOUND', 'Restaurant not found.', 404);
  return menuResult.parse({
    restaurant: rows[0].restaurant, estimated: profile.estimated,
    dishes: rows.flatMap(({ restaurant, dish }) => {
      const item = assess(restaurant, dish, profile);
      if (filters.city && filters.city !== restaurant.city) return [];
      if (filters.is_open !== undefined && filters.is_open !== restaurant.is_open) return [];
      return matches(restaurant, item, filters) ? [item] : [];
    }),
  });
}

export async function lockDishes(db: Connection, ids: string[], profile: Profile) {
  const { rows } = await db.query<Row>(joined + `
    WHERE d.id = ANY($1::text[]) ORDER BY d.id FOR SHARE OF d,r`, [ids]);
  return new Map(rows.map(({ restaurant, dish }) => [
    dish.id, { restaurant, dish: assess(restaurant, dish, profile) },
  ]));
}

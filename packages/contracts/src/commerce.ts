import { z } from 'zod';
import { allergen, city, diet } from './index.ts';

const id = z.uuid();
const cost = z.number().nonnegative();
const count = z.int().positive().max(2147483647);
const spice = z.int().min(0).max(5);
const veg = z.enum(['veg','egg','nonveg']);
const band = z.int().min(1).max(4);
const rating = z.number().min(0).max(5);
const name = z.string().trim().min(1);
export const filters = z.strictObject({
  query: name.optional(), restaurant_name: name.optional(), dish_name: name.optional(),
  city: z.string().trim().transform(s => city.options.find(c => c.toLowerCase() === s.toLowerCase())).pipe(city).optional(), cuisine: name.optional(), diet: diet.optional(), veg_type: veg.optional(),
  jain_friendly: z.boolean().optional(), exclude_allergens: z.array(allergen).optional(),
  min_price: cost.optional(), max_price: cost.optional(), under_price: cost.optional(),
  price_band: band.optional(), min_restaurant_rating: rating.optional(), min_dish_rating: rating.optional(),
  spice_level: spice.optional(), min_spice: spice.optional(), max_spice: spice.optional(),
  max_eta_minutes: cost.optional(), is_open: z.boolean().optional(),
});
export type Filters = z.infer<typeof filters>;
export const sourceRestaurant = z.strictObject({
  id: name, name, city, cuisine: name, description: z.string(), lat: z.number(), lng: z.number(), rating,
  open_hours: name, is_open: z.boolean(), price_band: band,
});
export const restaurantInfo = sourceRestaurant.omit({ description: true });
export const dishInfo = z.strictObject({
  id: name, restaurant_id: name, name, veg_type: veg, jain_friendly: z.boolean(),
  spice_level: spice, allergens: z.array(allergen), price: count, prep_minutes: count, rating,
});
export const menuDish = dishInfo.extend({
  distance_km: cost, travel_minutes: cost, eta_minutes: count,
  eligible: z.boolean(), reasons: z.array(z.enum(['CLOSED','DIET','ALLERGEN'])),
});
export type Restaurant = z.infer<typeof restaurantInfo>;
export type Dish = z.infer<typeof dishInfo>;
export type MenuDish = z.infer<typeof menuDish>;
export const menuResult = z.strictObject({
  restaurant: restaurantInfo, dishes: z.array(menuDish), estimated: z.boolean(),
});
export const restaurantResults = z.strictObject({ restaurants: z.array(menuResult) });
export const dishResults = z.strictObject({
  dishes: z.array(z.strictObject({ restaurant: restaurantInfo, dish: menuDish, estimated: z.boolean() })),
});

export const spendingLimit = z.strictObject({ amount: cost, inclusive: z.boolean().default(true) });
const edit = z.strictObject({ limit: spendingLimit.nullable().optional(), cart_version: z.int().nonnegative().optional() });
export const addItem = edit.extend({ dish_id: name, quantity: count.default(1) });
export const mealEdit = edit.extend({
  checks: filters.pick({diet:true, exclude_allergens:true, max_eta_minutes:true, max_spice:true,
    min_spice:true, max_price:true, under_price:true}).optional(),
  items: z.array(z.strictObject({ dish_id: name, quantity: count, restaurant_id: name, unit_price: count,
    eta_minutes: count })).min(1),
  profile_version: count, cart_version: z.int().nonnegative(),
});
export const setQuantity = edit.extend({ quantity: count });
export const replaceItem = edit.extend({ dish_id: name, quantity: count.optional() });
export const changeBudget = edit.extend({ limit: spendingLimit.nullable() });
export const lineId = id;
export const orderId = id;
export const previewRequest = z.strictObject({
  cart_version: z.int().nonnegative().optional(), accept_default_overrun: z.boolean().optional(),
});
export const placement = z.strictObject({
  confirmation_id: id, second_token: id.optional(), decline: z.boolean().optional(),
});
export type Placement = z.infer<typeof placement>;
export type CartEdit =
  | ({ action: 'meal' } & z.infer<typeof mealEdit>)
  | ({ action: 'add' } & z.infer<typeof addItem>)
  | ({ action: 'set'; line_id: string } & z.infer<typeof setQuantity>)
  | ({ action: 'replace'; line_id: string } & z.infer<typeof replaceItem>)
  | ({ action: 'budget' } & z.infer<typeof changeBudget>)
  | { action: 'remove'; line_id: string; cart_version?: number }
  | { action: 'clear'; cart_version?: number };

const destination = z.strictObject({
  city, address: z.string().describe('Saved delivery address when supplied').nullable(), lat: z.number(), lng: z.number(), estimated: z.boolean(),
});
const line = z.strictObject({
  line_id: id, dish_id: name, dish_name: name, restaurant_id: name, restaurant_name: name,
  quantity: count, unit_price: count, line_total: z.int().positive(), eta_minutes: count,
});
export const cartResult = z.strictObject({
  cart_id: id, version: z.int().nonnegative(), profile_version: count,
  destination, currency: z.literal('INR'), total: z.int().nonnegative(), eta_minutes: z.int().nonnegative(),
  items: z.array(line.extend({ reasons: menuDish.shape.reasons, veg_type: veg, jain_friendly: z.boolean() })),
  limit: spendingLimit.nullable(), default_budget: cost.nullable(), budget_conflict: z.boolean(),
});
export type Cart = z.infer<typeof cartResult>;
export const previewResult = cartResult.extend({
  confirmation_id: id, expires_at: z.iso.datetime(), additional_confirmation: z.boolean(),
});
export const orderState = z.enum(['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED']);
export const orderResult = z.strictObject({
  order_id: id, status: orderState, destination, items: z.array(line),
  total: z.int().positive(), currency: z.literal('INR'), eta_minutes: count, placed_at: z.iso.datetime(),
  events: z.array(z.strictObject({ id: z.string(), status: orderState, occurred_at: z.iso.datetime() })),
});
export type DeliveryEvent = z.infer<typeof orderResult>['events'][number] & { order_id: string };
export const placementResult = z.discriminatedUnion('code', [
  z.strictObject({ code: z.literal('RECONFIRM_REQUIRED'), confirmation_id: id, second_token: id, total: cost }),
  z.strictObject({ code: z.literal('DECLINED') }),
  z.strictObject({ code: z.literal('PLACED'), order: orderResult }),
]);
export const commerceError = z.strictObject({ code: z.string(), message: z.string() });

export const historyResult = z.strictObject({ orders: z.array(orderResult) });
export type Preview = z.infer<typeof previewResult>;

import { z } from 'zod';
import {
  addItem, mealEdit, changeBudget, filters, lineId, orderId, orderResult, placement, placementResult,
  previewRequest, replaceItem, setQuantity, spendingLimit,
} from './commerce.ts';

const f = filters.shape;
export const searchInput = filters.extend({
  query: f.query.describe('Text in the restaurant, cuisine or dish name'),
  restaurant_name: f.restaurant_name.describe('Part of the restaurant name'),
  dish_name: f.dish_name.describe('Part of the dish name'),
  city: f.city.describe('Catalog city, defaults to your profile city'),
  cuisine: f.cuisine.describe('Cuisine name, case insensitive'),
  diet: f.diet.describe('Additional diet, cannot relax your profile'),
  veg_type: f.veg_type.describe('Exact dish classification'),
  jain_friendly: f.jain_friendly.describe('Require or exclude Jain-friendly dishes'),
  exclude_allergens: f.exclude_allergens.describe('Exclude any of these in addition to profile exclusions'),
  min_price: f.min_price.describe('Minimum unit price in INR'),
  max_price: f.max_price.describe('Maximum unit price in INR, inclusive'),
  under_price: f.under_price.describe('Exclusive upper bound on unit price in INR'),
  price_band: f.price_band.describe('Restaurant price band from 1 to 4'),
  min_restaurant_rating: f.min_restaurant_rating.describe('Minimum restaurant rating out of 5'),
  min_dish_rating: f.min_dish_rating.describe('Minimum dish rating out of 5'),
  spice_level: f.spice_level.describe('Exact spice level from 0 to 5'),
  min_spice: f.min_spice.describe('Lowest acceptable spice level'),
  max_spice: f.max_spice.describe('Highest acceptable spice level'),
  max_eta_minutes: f.max_eta_minutes.describe('Maximum preparation plus travel time in minutes'),
  is_open: f.is_open.describe('Select open or closed restaurants. Search defaults to open, menu allows either.'),
});
export const menuInput = searchInput.extend({
  restaurant_id: z.string().trim().min(1).describe('Original restaurant ID, e.g. R001'),
});

const version = previewRequest.shape.cart_version.describe('Optional expected cart version for this edit or preview');
export const cartInput = z.strictObject({
  action: z.enum(['add','set','replace','remove','budget','clear','meal']).optional()
    .describe('Defaults to add. Set the absolute quantity, replace or remove a line, set a budget, or clear the cart.'),
  dish_id: addItem.shape.dish_id.optional().describe('Dish ID for add or the new dish for replace'),
  quantity: setQuantity.shape.quantity.optional().describe('Positive count. Add defaults to one, set requires a count, replace retains it if omitted.'),
  line_id: lineId.optional().describe('Existing cart line UUID for set, replace or remove'),
  // Avoid auto-populating a partial optional limit in schema-driven forms.
  limit: spendingLimit.extend({ inclusive: z.boolean().optional() }).nullable().optional().describe('Explicit whole-cart INR limit. Use null to unset. Omit for remove or clear.'),
  checks: mealEdit.shape.checks.describe('Extra meal constraints to recheck under the cart lock'),
  items: mealEdit.shape.items.optional().describe('Checked current menu lines for a single atomic meal addition'),
  profile_version: mealEdit.shape.profile_version.optional().describe('Required with meal'),
  cart_version: version,
});

// Keep the wire schema a flat object. Validate action-specific fields before calling the service.
export const cartAction = z.discriminatedUnion('action', [
  mealEdit.extend({ action: z.literal('meal') }),
  addItem.extend({ action: z.literal('add') }),
  setQuantity.extend({ action: z.literal('set'), line_id: lineId }),
  replaceItem.extend({ action: z.literal('replace'), line_id: lineId }),
  changeBudget.extend({ action: z.literal('budget') }),
  z.strictObject({ action: z.literal('remove'), line_id: lineId, cart_version: version }),
  z.strictObject({ action: z.literal('clear'), cart_version: version }),
]);
export const previewInput = previewRequest.extend({
  cart_version: version,
  accept_default_overrun: previewRequest.shape.accept_default_overrun.describe('True only after approval to exceed the saved default for this order'),
});
export const placeInput = placement.extend({
  confirmation_id: placement.shape.confirmation_id.describe('Unexpired ID from preview_order for this user and unchanged cart'),
  second_token: placement.shape.second_token.describe('Only after separate approval above INR 2000, from RECONFIRM_REQUIRED'),
  decline: placement.shape.decline.describe('Set true to reject and close this preview'),
});
export const orderInput = z.strictObject({ order_id: orderId.describe('Order UUID from a successful placement') });

// Legacy MCP clients require an object at the root. Enforce the exact variant on the server.
export const placeOutput = z.strictObject({
  code: z.enum(['PLACED','RECONFIRM_REQUIRED','DECLINED']),
  order: orderResult.optional().describe('Present for PLACED'),
  confirmation_id: placement.shape.confirmation_id.optional().describe('Present for RECONFIRM_REQUIRED'),
  second_token: placement.shape.second_token.describe('Present for RECONFIRM_REQUIRED'),
  total: z.number().nonnegative().optional().describe('INR total for RECONFIRM_REQUIRED'),
}).refine(result => placementResult.safeParse(result).success);

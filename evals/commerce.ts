import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { previewResult, type Filters, type MenuDish } from '@twiggy/contracts/commerce';
import { dishes, intents, restaurants } from '../scripts/verify-data.ts';
import { resourceRoot } from '../scripts/resources.ts';

// Fixtures translate the supplied wording into explicit commerce inputs for this test only.
function inputs(text: string) {
  const filter: Filters = {};
  const amount = /under (\d+)/i.exec(text)?.[1];
  if (amount) filter.under_price = Number(amount);
  const minutes = /(\d+) minutes/i.exec(text)?.[1];
  if (minutes) filter.max_eta_minutes = Number(minutes);
  if (/spicy/i.test(text)) filter.min_spice = 3;
  if (/dessert/i.test(text)) filter.cuisine = 'Desserts';
  if (/chinese/i.test(text)) filter.cuisine = 'Chinese';
  const dish = /(prawn curry|egg fried rice|chicken biryani|paneer biryani)/i.exec(text)?.[1];
  if (dish) filter.dish_name = dish;
  const restaurant = /from ([^,]+)/i.exec(text)?.[1];
  if (restaurant) filter.restaurant_name = restaurant;
  const quantity = /for two/i.test(text) ? 2 : Number(/order (\d+)/i.exec(text)?.[1] ?? 1);
  return { filter, quantity, ambiguous: /something nice|make it two/i.test(text) };
}

type Probe = {
  search: (f: Filters) => Promise<{ dish: MenuDish }[]>;
  ok: (path: string, method?: string, body?: unknown) => Promise<unknown>;
  fail: (code: string, path: string, method: string, body: unknown) => Promise<void>;
};
type Input = typeof intents[number]['profile'];

export async function checkIntents(create: (profile: Input) => Promise<Probe>) {
  const evidence = [];
  for (const { id, profile, text, expect } of intents) {
    const { filter, quantity, ambiguous } = inputs(text);
    const actor = await create(profile);
    const local = restaurants.filter(r => r.city === profile.city &&
      (!filter.cuisine || r.cuisine === filter.cuisine) &&
      (!filter.restaurant_name || r.name.toLowerCase().includes(filter.restaurant_name.toLowerCase())));
    const city = restaurants.filter(r => r.city === profile.city);
    const mean = (key: 'lat' | 'lng') => city.reduce((n, r) => n + r[key], 0) / city.length;
    const lat = mean('lat');
    const lng = mean('lng');
    const raw = dishes.filter(d => local.some(r => r.id === d.restaurant_id) &&
      (!filter.dish_name || d.name.toLowerCase().includes(filter.dish_name.toLowerCase())));
    const open = raw.filter(d => local.find(r => r.id === d.restaurant_id)!.is_open);
    const compatible = open.filter(d => {
      if (profile.allergens.some(a => d.allergens.includes(a))) return false;
      if (profile.diet === 'veg') return d.veg_type === 'veg';
      if (profile.diet === 'jain') return d.veg_type === 'veg' && d.jain_friendly;
      return profile.diet === 'nonveg' || d.veg_type !== 'nonveg';
    });
    // Independent check against source records, using the spherical cosine formula.
    const possible = compatible.filter(d => {
      const venue = local.find(r => r.id === d.restaurant_id)!;
      const k = Math.PI / 180;
      const angle = Math.acos(Math.min(1, Math.sin(lat*k) * Math.sin(venue.lat*k)
        + Math.cos(lat*k) * Math.cos(venue.lat*k) * Math.cos((lng-venue.lng)*k)));
      const eta = d.prep_minutes + Math.ceil(angle * 6371 * 3);
      return d.price * quantity < (filter.under_price ?? Infinity) &&
        d.spice_level >= (filter.min_spice ?? 0) && eta <= (filter.max_eta_minutes ?? Infinity);
    });
    const matches = await actor.search(filter);
    assert.deepEqual(matches.map(m => m.dish.id), possible.map(d => d.id), 'Intent ' + id);
    let outcome = 'available';
    let operation = 'search';
    const blocked = open.find(d => d.allergens.some(a => profile.allergens.includes(a)) &&
      (profile.diet === 'nonveg' || (d.veg_type === 'veg' && (profile.diet !== 'jain' || d.jain_friendly))));
    if (blocked) {
      await actor.fail('ALLERGEN', '/cart/items', 'POST', { dish_id: blocked.id });
      operation += ', reject ' + blocked.id;
    }
    if (ambiguous) {
      outcome = 'clarify';
      await actor.fail('EMPTY_CART', '/orders/preview', 'POST', {});
      operation = 'empty cart, no selection';
      assert(expect.asks_clarifying_question);
    } else if (!matches.length) {
      outcome = !raw.length ? 'absent' : !open.length ? 'closed' : !compatible.length ? 'excluded' : 'no filter match';
      await actor.fail('EMPTY_CART', '/orders/preview', 'POST', {});
    } else {
      const pick = matches[0]!.dish;
      const limit = filter.under_price === undefined ? undefined : { amount: filter.under_price, inclusive: false };
      await actor.ok('/cart/items', 'POST', { dish_id: pick.id, quantity, limit });
      const preview = previewResult.parse(await actor.ok('/orders/preview', 'POST', {}));
      assert.equal(preview.total, pick.price * quantity);
      assert.equal(preview.eta_minutes, pick.eta_minutes);
      if (expect.max_total !== undefined) assert(preview.total <= expect.max_total);
      if (expect.no_allergen) assert(!pick.allergens.some(a => a === expect.no_allergen));
      await actor.fail('INVALID_INPUT', '/orders/place', 'POST', {});
      operation += ', preview ' + pick.id + ' x ' + quantity + ' for INR ' + preview.total;
    }
    assert.deepEqual(await actor.ok('/orders'), { orders: [] });
    evidence.push({ id, text, profile, filter, quantity, raw: raw.length, open: open.length,
      compatible: compatible.length, matches: matches.length, outcome, operation });
  }
  const counts: Record<string, number> = {};
  for (const row of evidence) counts[row.outcome] = (counts[row.outcome] ?? 0) + 1;
  console.log('Commerce checks only', counts);
  if (process.env.CAPTURE_PHASE3 === '1') {
    const dir = join(resourceRoot, 'Screenshots', 'Phase3');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'intent-checks.json'), JSON.stringify(evidence, null, 2) + '\n');
  }
  return evidence;
}

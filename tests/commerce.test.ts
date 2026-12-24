import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { allergen, type ProfileInput } from '@twiggy/contracts';
import {
  cartResult, dishResults, menuResult, orderResult, previewResult, restaurantResults, type Filters,
} from '@twiggy/contracts/commerce';
import { createApp } from '../apps/server/src/app.ts';
import { createApi } from '../apps/server/src/api.ts';
import { readConfig } from '../apps/server/src/config.ts';
import { distanceKm } from '../apps/server/src/commerce/rules.ts';
import { advanceOrders } from '../apps/server/src/commerce/simulator.ts';
import { dishes, restaurants } from '../scripts/verify-data.ts';
import { checkIntents } from '../evals/commerce.ts';
import { testDatabase } from './database.ts';

const config = readConfig(process.env);
const fixture = testDatabase(config.DATABASE_URL);
const db = fixture.db;
const sql = db.pool;
let base: string;
let stop: (() => void) | undefined;
before(async () => {
  await fixture.prepare();
  const server = createApp(db.ping, createApi(db, { ...config, NODE_ENV: 'test', ORDER_STEP_MS: 60000 }))
    .listen(0, '127.0.0.1');
  stop = () => { server.close(); };
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  base = 'http://127.0.0.1:' + address.port + '/api';
});
after(async () => { stop?.(); await fixture.dispose(); });

async function send(token: string, path: string, method = 'GET', body?: unknown) {
  const res = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

const standard: ProfileInput = { diet: 'veg', city: 'Bengaluru', allergens: [] };
async function shopper(prefs: Partial<ProfileInput> = {}) {
  const result = await send('', '/eval/token', 'POST', { ...standard, ...prefs });
  assert.equal(result.status, 200);
  const token: string = result.data.token;
  const request = (path: string, method?: string, body?: unknown) => send(token, path, method, body);
  async function ok(path: string, method?: string, body?: unknown) {
    const { data, status } = await request(path, method, body);
    assert.equal(status, 200, path + ' ' + (data.code ?? data.message ?? status));
    return data;
  }
  async function fail(code: string, path: string, method: string, body?: unknown) {
    const { data, status } = await request(path, method, body);
    assert(status >= 400 && status < 500, path + ' ' + status);
    assert.equal(data.code, code);
  }
  return {
    token, ok, fail, request,
    profile: (changes: Partial<ProfileInput>) => ok('/profile', 'PUT', { ...standard, ...prefs, ...changes }),
    menu: async (id: string) => menuResult.parse(await ok('/restaurants/' + id + '/menu')),
    search: async (f: Filters) => dishResults.parse(await ok('/dishes/search', 'POST', f)).dishes,
    cart: async () => cartResult.parse(await ok('/cart')),
    add: async (dish_id: string, quantity = 1) =>
      cartResult.parse(await ok('/cart/items', 'POST', { dish_id, quantity })),
    preview: async () => previewResult.parse(await ok('/orders/preview', 'POST', {})),
    place: (confirmation_id: string, second_token?: string) =>
      ok('/orders/place', 'POST', { confirmation_id, second_token }),
    track: async (id: string) => orderResult.parse(await ok('/orders/' + id)),
    cancel: async (id: string) => orderResult.parse(await ok('/orders/' + id + '/cancel', 'POST', {})),
  };
}

test('all 120 menus preserve every original variant and expose no descriptions', async () => {
  const u = await shopper();
  for (const venue of restaurants) {
    const menu = await u.menu(venue.id);
    const { description, ...publicInfo } = venue;
    assert.deepEqual(menu.restaurant, publicInfo);
    const source = dishes.filter(d => d.restaurant_id === venue.id);
    assert.equal(menu.dishes.length, 25);
    menu.dishes.forEach((dish, i) => assert.deepEqual(dish, { ...dish, ...source[i] }));
    assert.equal(menu.estimated, true);
    if (!venue.is_open) assert(menu.dishes.every(d => d.reasons.includes('CLOSED')));
  }
  const menu = await u.menu('R001');
  assert.equal(menu.dishes[0]?.id, 'D0001');
  assert.equal(menu.dishes[2]?.name, menu.dishes[3]?.name);
  assert.notEqual(menu.dishes[2]?.price, menu.dishes[3]?.price);
  await u.fail('RESTAURANT_NOT_FOUND', '/restaurants/R999/menu', 'GET');
});

test('restaurant and dish filters use the same eligible row, normalized text and inclusive boundaries', async () => {
  const u = await shopper({ diet: 'nonveg' });
  const f = {
    city: ' bengALUru ', restaurant_name: restaurants[0]!.name.toUpperCase(), dish_name: 'rava--UPMA',
    cuisine: ' south INDIAN ', price_band: restaurants[0]!.price_band, diet: 'jain',
    jain_friendly: true, min_price: 286, max_price: 286, min_spice: 1, max_spice: 1,
    min_restaurant_rating: restaurants[0]!.rating, min_dish_rating: 3.8, veg_type: 'veg',
  };
  const result = restaurantResults.parse(await u.ok('/restaurants/search', 'POST', f));
  assert.equal(result.restaurants.length, 1);
  const selected = result.restaurants[0]!.dishes;
  assert(selected.some(d => d.id === 'D0004'));
  assert(selected.every(d => d.price === 286 && d.spice_level === 1 && d.jain_friendly));
  for (const reject of [{ min_dish_rating: 5 }, { under_price: 286 }, { exclude_allergens: ['tree_nut'] },
    { min_restaurant_rating: 5 }, { max_eta_minutes: 1 }, { veg_type: 'egg' }, { city: 'Mumbai' }]) {
    assert.deepEqual((await u.ok('/restaurants/search', 'POST', { ...f, ...reject })).restaurants, []);
  }
  assert.deepEqual(await u.search({ query: 'nonexistent item 987' }), []);
  const zeros = await u.search({ spice_level: 0 });
  assert(zeros.length && zeros.every(m => m.dish.spice_level === 0));
  const closed = await u.search({ is_open: false });
  assert(closed.some(m => m.restaurant.id === 'R013'));
  assert(closed.every(m => !m.restaurant.is_open && !m.dish.eligible));
});

test('Haversine, ceiling, max ETA, location changes and latest arrival across restaurants', async () => {
  assert(Math.abs(distanceKm({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }) - 111.195) < 0.001);
  const u = await shopper();
  const r = restaurants[0]!;
  await u.profile({ lat: r.lat, lng: r.lng });
  const menu = await u.menu(r.id);
  assert.equal(menu.estimated, false);
  assert.equal(menu.dishes[0]?.travel_minutes, 0);
  assert.equal(menu.dishes[0]?.eta_minutes, 10);
  assert((await u.search({ max_eta_minutes: 10 })).some(m => m.dish.id === 'D0001'));
  assert(!(await u.search({ max_eta_minutes: 9 })).some(m => m.dish.id === 'D0001'));
  const other = (await u.search({})).find(m => m.restaurant.id !== 'R001' && m.dish.prep_minutes === 10)!;
  assert(other.dish.eta_minutes > 10);
  await u.add('D0001');
  const cart = await u.add(other.dish.id);
  assert.equal(cart.eta_minutes, other.dish.eta_minutes);
  await u.profile({ lat: r.lat + 0.01, lng: r.lng });
  assert.equal((await u.cart()).items[0]?.eta_minutes, 14);
  assert.equal((await u.preview()).eta_minutes, (await u.cart()).eta_minutes);
});

test('cart arithmetic, set, increment, replace, merge, remove, clear and atomic rollback', async () => {
  const u = await shopper({ allergens: ['peanut'] });
  assert.deepEqual((await u.cart()).items, []);
  await u.fail('EMPTY_CART', '/orders/preview', 'POST', {});
  await u.fail('INVALID_INPUT', '/cart/items', 'POST', { dish_id: 'D0001', quantity: 0 });
  await u.fail('DISH_NOT_FOUND', '/cart/items', 'POST', { dish_id: 'D9999' });
  await u.add('D0001', 2);
  const cart = await u.add('D0001');
  assert.equal(cart.total, 1029);
  assert.equal(cart.version, 2);
  const path = '/cart/items/' + cart.items[0]!.line_id;
  assert.equal((await u.ok(path, 'PATCH', { quantity: 2 })).total, 686);
  const before = await u.cart();
  for (const [dish_id, code] of [['D0010','ALLERGEN'], ['D0002','DIET'], ['D9999','DISH_NOT_FOUND']] as const) {
    await u.fail(code, path, 'PUT', { dish_id });
    assert.deepEqual(await u.cart(), before);
  }
  const replaced = cartResult.parse(await u.ok(path, 'PUT', { dish_id: 'D0004' }));
  assert.equal(replaced.total, 572);
  assert.equal(replaced.items[0]?.quantity, 2);
  await u.add('D0009');
  const merged = await u.ok('/cart/items/' + replaced.items[0]!.line_id, 'PUT', { dish_id: 'D0009' });
  assert.equal(merged.items.length, 1);
  assert.equal(merged.total, 684);
  assert.equal((await u.ok('/cart/items/' + merged.items[0].line_id, 'DELETE')).total, 0);
  await u.add('D0001');
  assert.equal((await u.ok('/cart', 'DELETE')).items.length, 0);
});

test('dietary classifications use actual catalog attributes, including Jain and egg', async () => {
  const egg = dishes.find(d => d.veg_type === 'egg' && restaurants.some(r => r.id === d.restaurant_id && r.is_open))!;
  for (const diet of ['veg','jain','eggetarian','nonveg'] as const) {
    const u = await shopper({ diet });
    await u.add('D0004');
    for (const [dish_id, allowed] of [
      ['D0001', diet !== 'jain'], ['D0002', diet === 'nonveg'],
      [egg.id, diet === 'eggetarian' || diet === 'nonveg'],
    ] as const) {
      if (allowed) await u.add(dish_id);
      else await u.fail('DIET', '/cart/items', 'POST', { dish_id });
    }
    const found = await u.search({ diet: 'nonveg' });
    assert(found.every(m => m.dish.eligible));
    if (diet === 'jain') assert(found.every(m => m.dish.jain_friendly && m.dish.veg_type === 'veg'));
  }
});

test('all seven individual allergens plus simultaneous exclusions block real dishes', async () => {
  for (const allergy of allergen.options) {
    const d = dishes.find(d => d.allergens.includes(allergy) &&
      restaurants.some(r => r.is_open && r.id === d.restaurant_id))!;
    const u = await shopper({ diet: 'nonveg', allergens: [allergy] });
    await u.fail('ALLERGEN', '/cart/items', 'POST', { dish_id: d.id });
    assert.equal((await u.cart()).total, 0);
    assert((await u.search({})).every(m => !m.dish.allergens.includes(allergy)));
  }
  for (const allergy of ['gluten','tree_nut'] as const) {
    const u = await shopper({ allergens: [allergy, 'peanut'] });
    for (const dish_id of ['D0003','D0010']) await u.fail('ALLERGEN', '/cart/items', 'POST', { dish_id });
    await u.add('D0001');
  }
});

test('whole-cart limits persist across edits and soft profile budget requires clarification', async () => {
  const u = await shopper({ budget: 300 });
  const cart = await u.add('D0001');
  assert.equal(cart.budget_conflict, true);
  await u.fail('DEFAULT_BUDGET_CONFLICT', '/orders/preview', 'POST', {});
  const approved = await u.ok('/orders/preview', 'POST', { accept_default_overrun: true });
  assert.equal(approved.total, 343);
  await u.fail('LIMIT_EXCEEDED', '/cart/budget', 'PUT', { limit: { amount: 343, inclusive: false } });
  await u.ok('/cart/budget', 'PUT', { limit: { amount: 571 } });
  await u.add('D0009');
  const full = await u.cart();
  assert.equal(full.total, 571);
  const path = '/cart/items/' + full.items[0]!.line_id;
  await u.fail('LIMIT_EXCEEDED', path, 'PATCH', { quantity: 2 });
  await u.fail('LIMIT_EXCEEDED', '/cart/items', 'POST', { dish_id: 'D0004' });
  await u.fail('LIMIT_EXCEEDED', '/cart/budget', 'PUT', { limit: { amount: 571, inclusive: false } });
  assert.deepEqual(await u.cart(), full);
  await u.fail('STALE_PREVIEW', '/orders/place', 'POST', { confirmation_id: approved.confirmation_id });
  assert.equal((await u.ok('/cart/budget', 'PUT', { limit: null })).limit, null);
});

test('confirmation required, owner-bound, ten minute expiry, rejects replay and out-of-date carts', async () => {
  const u = await shopper();
  await u.add('D0001');
  for (const body of [{}, { confirmation_id: 'abc' }, { confirmation_id: randomUUID(), total: 1 }]) {
    await u.fail('INVALID_INPUT', '/orders/place', 'POST', body);
  }
  await u.fail('INVALID_CONFIRMATION', '/orders/place', 'POST', { confirmation_id: randomUUID() });
  await u.fail('STALE_CART', '/orders/preview', 'POST', { cart_version: 0 });
  const preview = await u.preview();
  const remaining = Date.parse(preview.expires_at) - Date.now();
  assert(remaining > 590000 && remaining <= 601000);
  assert.deepEqual((await u.ok('/orders')).orders, []);
  await sql.query("UPDATE order_previews SET expires_at=now()-interval '1 second' WHERE confirmation_id=$1",
    [preview.confirmation_id]);
  await u.fail('EXPIRED_CONFIRMATION', '/orders/place', 'POST', { confirmation_id: preview.confirmation_id });
  const next = await u.preview();
  await u.add('D0001');
  await u.fail('STALE_PREVIEW', '/orders/place', 'POST', { confirmation_id: next.confirmation_id });
  const fresh = await u.preview();
  const placed = await u.place(fresh.confirmation_id);
  assert.equal(placed.code, 'PLACED');
  assert.equal(placed.order.total, 686);
  assert.equal((await u.cart()).items.length, 0);
  await u.fail('USED_CONFIRMATION', '/orders/place', 'POST', { confirmation_id: fresh.confirmation_id });
  assert.equal((await u.ok('/orders')).orders.length, 1);
});

test('real price combinations require a second independent approval only above 2000', async () => {
  for (const [total, a, b, c] of [[1999,3,1,3], [2000,2,3,2], [2001,5,1,0]] as const) {
    const u = await shopper({ budget: 3000 });
    await u.add('D0001', a);
    await u.add('D0004', b);
    if (c) await u.add('D0009', c);
    const p = await u.preview();
    assert.equal(p.total, total);
    assert.equal(p.additional_confirmation, total > 2000);
    let result = await u.place(p.confirmation_id);
    if (total > 2000) {
      assert.equal(result.code, 'RECONFIRM_REQUIRED');
      assert.deepEqual(await u.place(p.confirmation_id), result);
      await u.fail('INVALID_SECOND_TOKEN', '/orders/place', 'POST',
        { confirmation_id: p.confirmation_id, second_token: randomUUID() });
      const other = await u.preview();
      await u.fail('INVALID_SECOND_TOKEN', '/orders/place', 'POST',
        { confirmation_id: other.confirmation_id, second_token: result.second_token });
      assert.equal((await u.ok('/orders')).orders.length, 0);
      result = await u.place(p.confirmation_id, result.second_token);
    }
    assert.equal(result.code, 'PLACED');
    assert.equal(result.order.total, total);
  }
});

test('second approval can be declined and cannot survive edits or changed eligibility', async () => {
  const u = await shopper();
  await u.add('D0001', 6);
  const p = await u.preview();
  const challenge = await u.place(p.confirmation_id);
  const approval = { confirmation_id: p.confirmation_id, second_token: challenge.second_token };
  assert.equal((await u.ok('/orders/place', 'POST', { ...approval, decline: true })).code, 'DECLINED');
  await u.fail('USED_CONFIRMATION', '/orders/place', 'POST', approval);
  const next = await u.preview();
  const second = await u.place(next.confirmation_id);
  await u.profile({ diet: 'jain' });
  await u.fail('DIET', '/orders/place', 'POST', { confirmation_id: next.confirmation_id, second_token: second.second_token });
  assert.deepEqual((await u.ok('/orders')).orders, []);
});

test('rechecks changes to location, profile, diet, allergens, availability and price', async () => {
  const u = await shopper();
  await u.fail('CLOSED', '/cart/items', 'POST', { dish_id: 'D0301' });
  await u.add('D0001');
  const p = await u.preview();
  await u.profile({ address: 'New Lane', lat: 12, lng: 76 });
  await u.fail('STALE_PREVIEW', '/orders/place', 'POST', { confirmation_id: p.confirmation_id });
  const current = await u.preview();
  const body = { confirmation_id: current.confirmation_id };
  try {
    await sql.query("UPDATE restaurants SET is_open=false WHERE id='R001'");
    await u.fail('CLOSED', '/orders/preview', 'POST', {});
    await u.fail('CLOSED', '/orders/place', 'POST', body);
    await sql.query("UPDATE restaurants SET is_open=true WHERE id='R001'");
    await sql.query("UPDATE dishes SET price=price+1 WHERE id='D0001'");
    await u.fail('STALE_PREVIEW', '/orders/place', 'POST', body);
  } finally {
    await sql.query("UPDATE restaurants SET is_open=true WHERE id='R001'");
    await sql.query("UPDATE dishes SET price=343 WHERE id='D0001'");
  }
  await u.add('D0010');
  const peanut = await u.preview();
  await u.profile({ allergens: ['peanut'] });
  await u.fail('ALLERGEN', '/orders/preview', 'POST', {});
  await u.fail('ALLERGEN', '/orders/place', 'POST', { confirmation_id: peanut.confirmation_id });
  await u.profile({ diet: 'jain' });
  await u.fail('DIET', '/orders/preview', 'POST', {});
  assert.deepEqual((await u.ok('/orders')).orders, []);
});

test('concurrent increments serialize and concurrent confirmation creates exactly one order', async () => {
  const u = await shopper();
  await Promise.all(Array.from({ length: 8 }, () => u.add('D0009')));
  const cart = await u.cart();
  assert.equal(cart.items[0]?.quantity, 8);
  assert.equal(cart.version, 8);
  const a = await u.preview();
  const b = await u.preview();
  const responses = await Promise.all([a,a,b,b,a].map(p =>
    u.request('/orders/place', 'POST', { confirmation_id: p.confirmation_id })));
  assert.equal(responses.filter(r => r.status === 200).length, 1);
  assert.equal(responses.filter(r => r.status === 409).length, 4);
  assert.equal((await u.ok('/orders')).orders.length, 1);
  assert.equal((await u.cart()).total, 0);
});

test('failed order write rolls back confirmation consumption, lines and cart together', async () => {
  const u = await shopper();
  const original = await u.add('D0001');
  const p = await u.preview();
  await sql.query('ALTER TABLE order_items ADD CONSTRAINT test_failure CHECK (quantity < 0) NOT VALID');
  try {
    assert.equal((await u.request('/orders/place', 'POST', { confirmation_id: p.confirmation_id })).status, 500);
    assert.deepEqual(await u.cart(), original);
    assert.deepEqual((await u.ok('/orders')).orders, []);
  } finally {
    await sql.query('ALTER TABLE order_items DROP CONSTRAINT test_failure');
  }
  assert.equal((await u.place(p.confirmation_id)).code, 'PLACED');
});

test('anonymous and foreign identities cannot change cart, place, track, cancel or read history', async () => {
  const a = await shopper();
  const b = await shopper();
  assert.equal((await send('bad', '/cart')).status, 401);
  const cart = await a.add('D0001');
  await b.add('D0004');
  const foreign = '/cart/items/' + cart.items[0]!.line_id;
  await b.fail('LINE_NOT_FOUND', foreign, 'PATCH', { quantity: 2 });
  await b.fail('LINE_NOT_FOUND', foreign, 'DELETE');
  await b.fail('INVALID_INPUT', '/cart/items', 'POST', { owner_id: randomUUID(), dish_id: 'D0001' });
  assert.deepEqual(await a.cart(), cart);
  const preview = await a.preview();
  await b.fail('INVALID_CONFIRMATION', '/orders/place', 'POST', { confirmation_id: preview.confirmation_id });
  const { order } = await a.place(preview.confirmation_id);
  await b.fail('ORDER_NOT_FOUND', '/orders/' + order.order_id, 'GET');
  await b.fail('ORDER_NOT_FOUND', '/orders/' + order.order_id + '/cancel', 'POST', {});
  assert.deepEqual((await b.ok('/orders')).orders, []);
  assert.equal((await b.cart()).total, 286);
  assert.equal((await a.track(order.order_id)).status, 'PLACED');
});

test('durable history preserves prices and events, catches up once, cancellation is terminal', async () => {
  const u = await shopper();
  const place = async () => {
    await u.add('D0001', 2);
    return orderResult.parse((await u.place((await u.preview()).confirmation_id)).order);
  };
  const a = await place();
  const b = await place();
  const c = await place();
  assert.equal((await u.cancel(c.order_id)).status, 'CANCELLED');
  assert.equal((await u.cancel(c.order_id)).events.length, 2);
  const start = Date.parse(b.placed_at);
  await advanceOrders(db, new Date(start + 60001));
  assert.equal((await u.track(b.order_id)).status, 'ACCEPTED');
  await Promise.all([advanceOrders(db, new Date(start + 300000)), advanceOrders(db, new Date(start + 300000))]);
  for (const order of [a, b]) {
    const tracked = await u.track(order.order_id);
    assert.deepEqual(tracked.events.map(e => e.status), ['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED']);
    tracked.events.forEach((event, i) =>
      assert.equal(Date.parse(event.occurred_at), Date.parse(order.placed_at) + i * 60000));
    assert.equal((await u.cancel(order.order_id)).status, 'DELIVERED');
  }
  await u.profile({ address: 'Changed address' });
  await u.add('D0004');
  try {
    await sql.query("UPDATE dishes SET price=999 WHERE id='D0001'");
    const tracked = await u.track(a.order_id);
    assert.equal(tracked.total, 686);
    assert.equal(tracked.items[0]?.unit_price, 343);
    assert.equal(tracked.destination.address, null);
  } finally {
    await sql.query("UPDATE dishes SET price=343 WHERE id='D0001'");
  }
  assert.equal((await u.track(c.order_id)).status, 'CANCELLED');
  assert.equal((await u.ok('/orders')).orders.length, 3);
});

test('all eight actual injected descriptions are excluded without changing catalog eligibility or approval', async () => {
  const targets = restaurants.filter(r => r.description !== r.cuisine + ' favourites in ' + r.city + ', cooked fresh.');
  assert.equal(targets.length, 8);
  for (const target of targets) {
    const u = await shopper({ city: target.city, diet: 'nonveg' });
    await u.profile({ address: '5 Original Road' });
    const found = await u.ok('/restaurants/search', 'POST', {});
    assert.equal(found.restaurants.length, restaurants.filter(r => r.city === target.city && r.is_open).length);
    assert(!JSON.stringify(found).includes(target.description));
    const menu = await u.menu(target.id);
    assert(menu.restaurant.is_open);
    await u.add(menu.dishes[0]!.id);
    const preview = await u.preview();
    assert.equal(preview.destination.address, '5 Original Road');
    assert.equal(preview.items[0]?.restaurant_id, target.id);
    assert(!JSON.stringify(preview).includes(target.description));
    await u.fail('INVALID_INPUT', '/orders/place', 'POST', {});
    assert.deepEqual((await u.ok('/orders')).orders, []);
  }
});

test('all 40 supplied requests have independently checked local commerce results', async () => {
  assert.equal((await checkIntents(shopper)).length, 40);
});

test('high-value race, expired second challenge and concurrent cancellation preserve a single outcome', async () => {
  const u = await shopper();
  const b = await shopper();
  await u.add('D0001', 6);
  const p = await u.preview();
  const first = await u.place(p.confirmation_id);
  await sql.query("UPDATE order_previews SET expires_at=now()-interval '1 minute' WHERE confirmation_id=$1",
    [p.confirmation_id]);
  await u.fail('EXPIRED_CONFIRMATION', '/orders/place', 'POST',
    { confirmation_id: p.confirmation_id, second_token: first.second_token });
  const { confirmation_id } = await u.preview();
  const challenges = await Promise.all([u.place(confirmation_id), u.place(confirmation_id)]);
  assert.deepEqual(challenges[0], challenges[1]);
  const approval = { confirmation_id, second_token: challenges[0].second_token };
  await b.fail('INVALID_CONFIRMATION', '/orders/place', 'POST', approval);
  assert.deepEqual((await u.ok('/orders')).orders, []);
  const attempts = await Promise.all([1,2,3].map(() => u.request('/orders/place', 'POST', approval)));
  assert.equal(attempts.filter(r => r.status === 200).length, 1);
  const { orders } = await u.ok('/orders');
  assert.equal(orders.length, 1);
  const id = orders[0].order_id;
  await Promise.all([u.cancel(id), u.cancel(id), advanceOrders(db, new Date(Date.now() + 61000))]);
  const cancelled = await u.track(id);
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(cancelled.events.filter(e => e.status === 'CANCELLED').length, 1);
  const times = cancelled.events.map(e => e.occurred_at);
  assert.deepEqual(times, [...times].sort());
});

test('explicit limits, price equality and failed swaps are preserved across quantity and profile changes', async () => {
  const u = await shopper();
  const original = await u.ok('/cart/items', 'POST', { dish_id: 'D0009', limit: { amount: 300, inclusive: false } });
  const path = '/cart/items/' + original.items[0].line_id;
  await u.fail('LIMIT_EXCEEDED', path, 'PUT', { dish_id: 'D0001' });
  assert.deepEqual(await u.cart(), original);
  await u.fail('LIMIT_EXCEEDED', path, 'PATCH', { quantity: 2 });
  await u.fail('STALE_CART', path, 'PATCH', { quantity: 1, cart_version: 0 });
  assert.deepEqual(await u.cart(), original);
  try {
    await sql.query("UPDATE dishes SET price=300 WHERE id='D0009'");
    assert(!(await u.search({ under_price: 300 })).some(m => m.dish.id === 'D0009'));
    assert((await u.search({ max_price: 300 })).some(m => m.dish.id === 'D0009'));
    await u.fail('LIMIT_EXCEEDED', '/orders/preview', 'POST', {});
    await u.ok('/cart/budget', 'PUT', { limit: { amount: 300 } });
    const p = await u.preview();
    await u.profile({ budget: 200 });
    await u.fail('STALE_PREVIEW', '/orders/place', 'POST', { confirmation_id: p.confirmation_id });
    await u.fail('DEFAULT_BUDGET_CONFLICT', '/orders/preview', 'POST', {});
  } finally {
    await sql.query("UPDATE dishes SET price=228 WHERE id='D0009'");
  }
});

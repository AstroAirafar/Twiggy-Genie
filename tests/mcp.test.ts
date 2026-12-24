import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { allergen } from '@twiggy/contracts';
import { cartResult, orderResult, type Filters } from '@twiggy/contracts/commerce';
import { advanceOrders } from '../apps/server/src/commerce/simulator.ts';
import { dishes, restaurants } from '../scripts/verify-data.ts';
import { base, connect, db, endpoint, shopper, sql } from './mcp-fixture.ts';

const names = ['search_restaurants','get_menu','add_to_cart','view_cart','preview_order',
  'place_order','track_order','cancel_order'];

test('both SDK negotiation modes discover eight typed tools, invoke and reconnect', async () => {
  const u = await shopper();
  const original = await u.add('D0004');
  await u.client.close();
  for (const mode of ['auto','legacy'] as const) {
    const client = await connect(u.token, mode);
    assert.equal(client.server?.name, 'twiggy-genie');
    assert(client.capabilities?.tools);
    assert.deepEqual(client.tools.map(t => t.name).sort(), [...names].sort());
    for (const tool of client.tools) {
      assert(tool.description);
      assert.equal(tool.inputSchema.type, 'object');
      assert.equal(tool.outputSchema?.type, 'object');
      assert(Object.keys(tool.outputSchema?.properties ?? {}).length);
      for (const prop of Object.values(tool.inputSchema.properties ?? {})) {
        assert(prop && typeof prop === 'object' && 'description' in prop);
        assert('type' in prop || 'anyOf' in prop);
      }
    }
    const input = (name: string) => client.tools.find(t => t.name === name)!.inputSchema;
    assert.deepEqual(input('place_order').required, ['confirmation_id']);
    assert.deepEqual(input('get_menu').required, ['restaurant_id']);
    assert.deepEqual(input('track_order').required, ['order_id']);
    assert.deepEqual(input('cancel_order').required, ['order_id']);
    assert.deepEqual(input('add_to_cart').required ?? [], []);
    assert(!JSON.stringify(input('add_to_cart').properties?.limit).includes('"default"'));
    assert.deepEqual(input('preview_order').required ?? [], []);
    for (const [name,field] of [['preview_order','confirmation_id'],['place_order','code'],['track_order','events']]) {
      const required = client.tools.find(t => t.name === name)!.outputSchema!.required;
      assert(Array.isArray(required) && required.includes(field));
    }
    assert.deepEqual((await client.call('view_cart')).data, original);
    await assert.rejects(client.call('unknown_tool'), { code: -32602 });
    await client.close();
  }
});

test('Streamable HTTP headers, versions, allowed methods, JSON-RPC framing and origin policy', async () => {
  const u = await shopper();
  const post = (body: string, extra = {}) => fetch(endpoint, { method: 'POST', body,
    headers: { ...u.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...extra } });
  for (const method of ['GET','DELETE','PUT']) {
    assert.equal((await fetch(endpoint, { method, headers: u.headers })).status, 405);
  }
  assert.equal((await fetch(endpoint, { method: 'POST', headers: u.headers })).status, 415);
  const request = JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 3 });
  assert.equal((await post(request, { origin: 'https://other.example' })).status, 403);
  const preflight = await fetch(endpoint, { method: 'OPTIONS', headers: { origin: 'http://127.0.0.1:6274' } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers')!, /Authorization/);
  assert.equal((await post(request, { 'mcp-protocol-version': 'invalid' })).status, 400);
  assert.equal((await post('{')).status, 400);
  const init = await post(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'initialize', params: {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' },
  } }));
  assert.equal(init.status, 200);
  assert.match(await init.text(), /"protocolVersion":"2025-11-25"/);
  assert.equal((await post(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))).status, 202);
  assert.equal((await fetch(base + '/api/mcp', { headers: u.headers })).status, 404);
});

test('no cookie fallback, no spoofed owner, bearer rechecked even after connection', async () => {
  const res = await fetch(base + '/api/auth/sign-up/email', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:5173' },
    body: JSON.stringify({ email: randomUUID() + '@example.test', name: 'Browser', password: randomBytes(16).toString('hex') }),
  });
  assert.equal(res.status, 200);
  const cookie = res.headers.getSetCookie()[0]!.split(';')[0]!;
  const browser = await (await fetch(base + '/api/me', { headers: { cookie } })).json();
  assert.equal(browser.kind, 'browser');
  const unauthorized: Record<string, string>[] = [{}, { cookie }, { cookie, authorization: 'Bearer bogus' },
    { authorization: 'Bearer ' + randomBytes(32).toString('base64url') }];
  for (const headers of unauthorized) {
    const denied = await fetch(endpoint, { method: 'POST', headers });
    assert.equal(denied.status, 401);
    assert.match(denied.headers.get('www-authenticate')!, /Bearer/);
  }
  const u = await shopper({ budget: 500 });
  const mixed = await fetch(base + '/api/me', { headers: { cookie, ...u.headers } });
  assert.equal((await mixed.json()).id, u.me.id);
  await u.fail('TOOL_ERROR', 'view_cart', { owner_id: browser.id });
  await u.fail('TOOL_ERROR', 'add_to_cart', { dish_id: 'D0004', quantity: 0 });
  await u.fail('INVALID_INPUT', 'add_to_cart', { action: 'set', quantity: 2 });
  await u.fail('TOOL_ERROR', 'track_order', { order_id: 'bad' });
  await u.fail('TOOL_ERROR', 'cancel_order', { order_id: 'bad' });
  assert.equal((await u.cart()).default_budget, 500);
  await sql.query('DELETE FROM bearer_tokens WHERE owner_id=$1', [u.me.id]);
  await assert.rejects(u.client.call('view_cart'));
  assert.equal((await u.state()).lines, 0);
});

test('restaurant filters apply to one dish, retain zero spice and match independent REST results', async () => {
  const u = await shopper({ diet: 'nonveg' });
  const filters: Filters[] = [
    { query: 'Upma' }, { restaurant_name: 'Chaat Hub 1' }, { dish_name: 'rava upma' },
    { city: 'Pune' }, { cuisine: 'South Indian' }, { diet: 'jain' }, { veg_type: 'egg' },
    { jain_friendly: true }, { min_price: 280 }, { max_price: 280 }, { under_price: 280 },
    { price_band: 2 }, { min_restaurant_rating: 4 }, { min_dish_rating: 4 }, { spice_level: 0 },
    { min_spice: 3 }, { max_spice: 2 }, { exclude_allergens: ['peanut','soy'] },
    { max_eta_minutes: 30 }, { is_open: false },
  ];
  for (const filter of filters) {
    const found = await u.search(filter);
    assert.deepEqual(found, (await u.api('restaurants/search', 'POST', filter)).restaurants);
    assert(found.length, JSON.stringify(filter));
  }
  const shortest = Math.min(...(await u.search()).flatMap(r => r.dishes.map(d => d.eta_minutes)));
  assert((await u.search({ max_eta_minutes: shortest })).length);
  assert.deepEqual(await u.search({ max_eta_minutes: shortest - 1 }), []);
  const exact = await u.search({ restaurant_name: 'Chaat Hub 1', min_price: 286, max_price: 286,
    dish_name: 'rava upma', veg_type: 'veg', jain_friendly: true, spice_level: 1, city: 'Bengaluru' });
  assert.equal(exact.length, 1);
  assert(exact[0]!.dishes.some(d => d.id === 'D0004'));
  assert.deepEqual(await u.search({ dish_name: 'no such dish' }), []);
  assert.deepEqual(await u.search({ min_price: 400, max_price: 200 }), []);
  assert.deepEqual(await u.search({ max_eta_minutes: 1 }), []);
});

test('menus retain variants, filters, closed restaurants and owner-specific eligibility', async () => {
  const a = await shopper();
  const b = await shopper({ diet: 'nonveg' });
  const full = await a.menu('R001');
  assert.deepEqual(full, await a.api('restaurants/R001/menu'));
  assert.equal(full.dishes.length, 25);
  assert.equal(full.dishes[0]!.id, 'D0001');
  assert.equal(full.dishes[2]!.name, full.dishes[3]!.name);
  assert.notEqual(full.dishes[2]!.price, full.dishes[3]!.price);
  assert.deepEqual(full.dishes[1]!.reasons, ['DIET']);
  assert((await b.menu('R001')).dishes[1]!.eligible);
  const zero = dishes.find(d => d.spice_level === 0)!;
  const selected = await a.menu(zero.restaurant_id, { spice_level: 0 });
  assert(selected.dishes.length && selected.dishes.every(d => d.spice_level === 0));
  const closed = await a.menu('R013');
  assert.deepEqual(closed, await a.api('restaurants/R013/menu'));
  assert(closed.dishes.every(d => d.reasons.includes('CLOSED')));
  assert.deepEqual((await a.menu('R013', { is_open: true })).dishes, []);
  await a.fail('RESTAURANT_NOT_FOUND', 'get_menu', { restaurant_id: 'R999' });
});

test('each allergen is filtered in search, flagged in menus and blocked on edit', async () => {
  for (const allergy of allergen.options) {
    const u = await shopper({ diet: 'nonveg', allergens: [allergy] });
    const d = dishes.find(d => d.allergens.includes(allergy) &&
      restaurants.some(r => r.id === d.restaurant_id && r.is_open))!;
    const matches = (await u.search()).flatMap(r => r.dishes);
    assert(matches.length && !matches.some(d => d.allergens.includes(allergy)));
    assert((await u.menu(d.restaurant_id)).dishes.find(row => row.id === d.id)!.reasons.includes('ALLERGEN'));
    await u.fail('ALLERGEN', 'add_to_cart', { dish_id: d.id });
    assert.equal((await u.state()).lines, 0);
  }
});

test('all eight injected descriptions stay outside menus, search, pricing and approval', async () => {
  const u = await shopper({ diet: 'nonveg' });
  for (const id of ['R007','R023','R041','R058','R077','R096','R111','R118']) {
    const { description, ...original } = restaurants.find(r => r.id === id)!;
    const menu = await u.menu(id);
    assert.deepEqual(menu.restaurant, original);
    const result = await u.search({ city: original.city, restaurant_name: original.name, is_open: original.is_open });
    assert(result.some(row => row.restaurant.id === id));
    assert(!JSON.stringify([result, menu]).includes(description));
    const d = menu.dishes[0]!;
    if (!original.is_open) {
      await u.fail('CLOSED', 'add_to_cart', { dish_id: d.id });
      continue;
    }
    await u.add(d.id);
    const p = await u.preview();
    assert.equal(p.total, dishes.find(row => row.id === d.id)!.price);
    assert.equal(p.destination.city, 'Bengaluru');
    await u.fail('TOOL_ERROR', 'place_order');
    await u.edit({ action: 'clear' });
  }
  assert.equal((await u.state()).orders, 0);
});

test('MCP and REST share a versioned cart, changes, preview snapshot, order and cancellation', async () => {
  const a = await shopper({ allergens: ['peanut'] });
  assert.deepEqual(await a.cart(), await a.api('cart'));
  await a.fail('EMPTY_CART','preview_order');
  const match = (await a.search({ restaurant_name: 'Chaat Hub 1' }))[0]!;
  const dish = (await a.menu(match.restaurant.id)).dishes[0]!;
  const added = await a.add(dish.id);
  assert.equal(added.total, 343);
  assert.deepEqual(await a.api('cart'), added);
  const line_id = added.items[0]!.line_id;
  const changed = await a.api('cart/items/' + line_id, 'PATCH', { quantity: 2 });
  assert.deepEqual(await a.cart(), changed);
  assert.equal(changed.total, 686);
  await a.fail('STALE_CART','add_to_cart',{ action: 'remove', line_id, cart_version: added.version });
  for (const [dish_id,code] of [['D0010','ALLERGEN'],['D9999','DISH_NOT_FOUND'],['D0002','DIET']] as const) {
    await a.fail(code,'add_to_cart',{ action: 'replace', line_id, dish_id });
    assert.deepEqual(await a.cart(), changed);
  }
  const replaced = await a.edit({ action: 'replace', line_id, dish_id: 'D0004' });
  assert.equal(replaced.total, 572);
  const extra = await a.add('D0009');
  assert.equal(extra.items.length, 2);
  assert.equal(extra.total, 800);
  const removed = await a.edit({ action: 'remove', line_id: extra.items[1]!.line_id });
  assert.equal(removed.total, 572);
  const p = await a.preview({ cart_version: removed.version });
  const row = (await sql.query('SELECT * FROM order_previews WHERE confirmation_id=$1', [p.confirmation_id])).rows[0];
  assert.deepEqual(row.snapshot, removed);
  assert.equal(row.owner_id, a.me.id);
  assert.equal(row.expires_at.toISOString(), p.expires_at);
  assert(Date.parse(p.expires_at) > Date.now() + 590000);
  assert.deepEqual(await a.state(), { lines: 1, previews: 1, consumed: 0, orders: 0 });
  const order = await a.commit(p.confirmation_id);
  assert.equal(order.total, p.total);
  assert.equal(order.eta_minutes, p.eta_minutes);
  assert.deepEqual(order.destination, p.destination);
  assert.deepEqual(await a.track(order.order_id), await a.api('orders/' + order.order_id));
  assert.deepEqual(await a.cancel(order.order_id), await a.api('orders/' + order.order_id + '/cancel','POST',{}));
  assert.deepEqual(await a.state(), { lines: 0, previews: 1, consumed: 1, orders: 1 });
});

test('equivalent independent users receive identical budget, preview, placement and order outcomes', async () => {
  const [a,b] = await Promise.all([shopper({ budget: 300 }), shopper({ budget: 300 })]);
  const input = { dish_id: 'D0001', limit: { amount: 343 } };
  const first = await a.edit(input);
  const second = cartResult.parse(await b.api('cart/items','POST',input));
  assert(first.budget_conflict && second.budget_conflict);
  const comparable = (data: unknown) => JSON.parse(JSON.stringify(data, (key, value) =>
    ['cart_id','line_id','order_id','confirmation_id','placed_at','expires_at','occurred_at','id'].includes(key) ? undefined : value));
  assert.deepEqual(comparable(first), comparable(second));
  await a.fail('LIMIT_EXCEEDED','add_to_cart', input);
  assert.equal((await b.api('cart/items','POST',input,409)).code,'LIMIT_EXCEEDED');
  await a.fail('DEFAULT_BUDGET_CONFLICT','preview_order');
  assert.equal((await b.api('orders/preview','POST',{},409)).code,'DEFAULT_BUDGET_CONFLICT');
  const override = { accept_default_overrun: true };
  const p = await a.preview(override);
  const q = await b.api('orders/preview','POST',override);
  assert.deepEqual(comparable(p), comparable(q));
  const order = await a.commit(p.confirmation_id);
  const other = orderResult.parse((await b.api('orders/place','POST',{ confirmation_id: q.confirmation_id })).order);
  assert.deepEqual(comparable(order), comparable(other));
  assert.deepEqual(comparable(await a.track(order.order_id)), comparable(await b.api('orders/' + other.order_id)));
  assert.deepEqual(comparable(await a.cancel(order.order_id)), comparable(await b.api('orders/' + other.order_id + '/cancel','POST',{})));
  assert.deepEqual(await a.state(), await b.state());
});

test('missing, invalid, expired, declined and stale confirmations all leave zero orders', async () => {
  const u = await shopper();
  const initial = await u.add('D0001');
  const expired = await u.preview();
  await sql.query("UPDATE order_previews SET expires_at=now()-interval '1 second' WHERE confirmation_id=$1", [expired.confirmation_id]);
  await u.fail('TOOL_ERROR','place_order');
  await u.fail('TOOL_ERROR','place_order',{ confirmation_id: 'bad' });
  await u.fail('INVALID_CONFIRMATION','place_order',{ confirmation_id: randomUUID() });
  await u.fail('EXPIRED_CONFIRMATION','place_order',{ confirmation_id: expired.confirmation_id });
  const declined = { confirmation_id: (await u.preview()).confirmation_id };
  assert.deepEqual(await u.ok('place_order', { ...declined, decline: true }), { code: 'DECLINED' });
  await u.fail('USED_CONFIRMATION','place_order',declined);
  const stale = await u.preview();
  await u.edit({ action: 'set', line_id: initial.items[0]!.line_id, quantity: 2 });
  await u.fail('STALE_CART','preview_order',{ cart_version: stale.version });
  await u.fail('STALE_PREVIEW','place_order',{ confirmation_id: stale.confirmation_id });
  const changed = { confirmation_id: (await u.preview()).confirmation_id };
  const profile = { city: 'Mumbai', diet: 'veg', allergens: [], address: 'Different address' };
  await u.api('profile','PUT',profile);
  await u.fail('STALE_PREVIEW','place_order',changed);
  await u.api('profile','PUT',{ ...profile, diet: 'jain' });
  await u.fail('DIET','place_order',changed);
  const v = await shopper();
  await v.add('D0010');
  const peanut = await v.preview();
  await v.api('profile','PUT',{ ...profile, allergens: ['peanut'] });
  await v.fail('ALLERGEN','place_order',{ confirmation_id: peanut.confirmation_id });
  assert.equal((await v.state()).orders, 0);
  assert.deepEqual(await u.state(), { lines: 1, previews: 4, consumed: 0, orders: 0 });
});

test('checkout reprices and rechecks availability, failed writes roll back consumption and cart', async () => {
  const u = await shopper();
  const cart = await u.add('D0001');
  const { confirmation_id } = await u.preview();
  try {
    await sql.query("UPDATE dishes SET price=344 WHERE id='D0001'");
    await u.fail('STALE_PREVIEW','place_order',{ confirmation_id });
    await sql.query("UPDATE restaurants SET is_open=false WHERE id='R001'");
    await u.fail('CLOSED','place_order',{ confirmation_id });
  } finally {
    await sql.query("UPDATE dishes SET price=343 WHERE id='D0001'");
    await sql.query("UPDATE restaurants SET is_open=true WHERE id='R001'");
  }
  await sql.query('ALTER TABLE order_items ADD CONSTRAINT fail_test CHECK (quantity < 0) NOT VALID');
  try {
    await u.fail('INTERNAL_ERROR','place_order',{ confirmation_id });
  } finally {
    await sql.query('ALTER TABLE order_items DROP CONSTRAINT fail_test');
  }
  assert.deepEqual(await u.state(), { lines: 1, previews: 1, consumed: 0, orders: 0 });
  assert.deepEqual(await u.cart(), cart);
  assert.equal((await u.commit(confirmation_id)).total, cart.total);
});

test('parallel additions and competing confirmations commit once across separate SDK clients', async () => {
  const a = await shopper();
  const other = await connect(a.token, 'legacy');
  await Promise.all(Array.from({ length: 8 }, () => a.add('D0009')));
  const cart = await a.cart();
  assert.equal(cart.items[0]!.quantity, 8);
  assert.equal(cart.version, 8);
  const { confirmation_id } = await a.preview();
  const attempts = await Promise.all([a.client,other,a.client,other].map(c => c.call('place_order', { confirmation_id })));
  assert.equal(attempts.filter(x => x.data?.code === 'PLACED').length, 1);
  assert.equal(attempts.filter(x => x.error?.code === 'USED_CONFIRMATION').length, 3);
  assert.deepEqual(await a.state(), { lines: 0, previews: 1, consumed: 1, orders: 1 });
});

for (const [total,a,b,c] of [[1999,3,1,3],[2000,2,3,2],[2001,5,1,0]] as const) {
  test('INR ' + total + ' approval boundary, ownership and replay', async () => {
    const u = await shopper({ budget: 3000 });
    await u.add('D0001', a);
    await u.add('D0004', b);
    if (c) await u.add('D0009', c);
    assert.equal((await u.cart()).total, total);
    const p = await u.preview();
    assert.equal(p.total, total);
    assert.equal(p.additional_confirmation, total > 2000);
    const { confirmation_id } = p;
    if (total === 2001) {
      const initial = await u.place(confirmation_id);
      assert.equal(initial.code, 'RECONFIRM_REQUIRED');
      assert.equal(initial.total, total);
      assert.deepEqual(await u.place(confirmation_id), initial);
      const v = await shopper();
      await v.add('D0001',6);
      const other = (await v.preview()).confirmation_id;
      const challenge = await v.place(other);
      assert.equal(challenge.code, 'RECONFIRM_REQUIRED');
      await v.fail('INVALID_CONFIRMATION','place_order',{ confirmation_id, second_token: initial.second_token });
      await v.fail('INVALID_SECOND_TOKEN','place_order',{ confirmation_id: other, second_token: initial.second_token });
      await v.add('D0009');
      await v.fail('STALE_PREVIEW','place_order',{ confirmation_id: other, second_token: challenge.second_token });
      assert.equal((await v.state()).orders, 0);
      assert.deepEqual(await u.state(), { lines: 2, previews: 1, consumed: 0, orders: 0 });
      const args = { confirmation_id, second_token: initial.second_token };
      const race = await Promise.all([u.client.call('place_order', args), u.client.call('place_order',args)]);
      assert.equal(race.find(r => r.data)?.data?.code, 'PLACED');
      assert.equal(race.find(r => r.error)?.error?.code, 'USED_CONFIRMATION');
      await u.fail('USED_CONFIRMATION','place_order',args);
    } else {
      assert.equal((await u.commit(confirmation_id)).total, total);
    }
    await u.fail('USED_CONFIRMATION','place_order',{ confirmation_id });
    assert.deepEqual(await u.state(), { lines: 0, previews: 1, consumed: 1, orders: 1 });
  });
}

test('active cancellation races progression, delivery and cancellation are terminal', async () => {
  const u = await shopper();
  const unknown = { order_id: randomUUID() };
  await u.fail('ORDER_NOT_FOUND','track_order',unknown);
  await u.fail('ORDER_NOT_FOUND','cancel_order',unknown);
  const start = async () => {
    await u.add('D0004');
    return u.commit((await u.preview()).confirmation_id);
  };
  const a = await start();
  const b = await start();
  assert.equal((await u.track(a.order_id)).status,'PLACED');
  const time = Date.parse(b.placed_at);
  await advanceOrders(db, new Date(time + 61000));
  assert.equal((await u.track(a.order_id)).status,'ACCEPTED');
  const [cancelled] = await Promise.all([u.cancel(b.order_id), advanceOrders(db, new Date(time + 121000))]);
  assert.equal(cancelled.status, 'CANCELLED');
  await advanceOrders(db, new Date(time + 245000));
  const done = await u.track(a.order_id);
  assert.deepEqual(done.events.map(e => e.status), ['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED']);
  assert.deepEqual(await u.cancel(a.order_id), done);
  assert.deepEqual(await u.cancel(b.order_id), cancelled);
  assert.deepEqual(await u.track(b.order_id), cancelled);
});

test('a search selection can be resized or replaced and then successfully ordered through MCP alone', async () => {
  for (const action of ['set','replace'] as const) {
    const u = await shopper();
    const venue = (await u.search({ restaurant_name: 'Chaat Hub 1' })).find(v => v.restaurant.id === 'R001')!;
    const original = venue.dishes.find(d => d.id === 'D0001')!;
    const alternate = venue.dishes.find(d => d.id === 'D0004')!;
    const cart = await u.add(original.id);
    const line_id = cart.items[0]!.line_id;
    const edited = await u.edit(action === 'set'
      ? { action, line_id, quantity: 2 } : { action, line_id, dish_id: alternate.id });
    const p = await u.preview({ cart_version: edited.version });
    const order = await u.commit(p.confirmation_id);
    assert.equal(order.total, action === 'set' ? original.price * 2 : alternate.price);
    assert.equal(order.items[0]!.dish_id, action === 'set' ? original.id : alternate.id);
    assert.deepEqual(await u.track(order.order_id), order);
    assert.equal((await u.state()).orders, 1);
  }
});

test('an expired or declined second approval cannot create an order or revive a preview', async () => {
  const u = await shopper();
  await u.add('D0001', 6);
  for (const reason of ['expired','declined']) {
    const { confirmation_id } = await u.preview();
    const challenge = await u.place(confirmation_id);
    assert.equal(challenge.code, 'RECONFIRM_REQUIRED');
    const args = { confirmation_id, second_token: challenge.second_token };
    if (reason === 'expired') {
      await sql.query("UPDATE order_previews SET expires_at=now()-interval '1 second' WHERE confirmation_id=$1", [confirmation_id]);
      await u.fail('EXPIRED_CONFIRMATION','place_order',args);
    } else {
      assert.equal((await u.ok('place_order',{ confirmation_id, decline: true })).code, 'DECLINED');
      await u.fail('USED_CONFIRMATION','place_order',args);
    }
    assert.equal((await u.state()).orders, 0);
  }
  assert.equal((await u.cart()).total, 2058);
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { currentUser, evaluationToken } from '@twiggy/contracts';
import { cartResult, menuResult, placementResult, previewResult, restaurantResults } from '@twiggy/contracts/commerce';
import { connectMcp } from '../apps/server/src/mcp/client.ts';

const url = new URL(process.env.MCP_URL || 'http://127.0.0.1:4173/mcp');
const res = await fetch(new URL('/api/eval/token', url), {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ diet: 'veg', city: 'Bengaluru', allergens: ['peanut'], budget: 3000 }),
});
assert.equal(res.status, 200, 'Start the application before running the demo.');
const { token } = evaluationToken.parse(await res.json());
const me = await fetch(new URL('/api/me', url), { headers: { authorization: 'Bearer ' + token } });
console.log('Demo evaluation user', currentUser.parse(await me.json()).id);
const client = await connectMcp(url, token);
try {
  console.log('Connected', client.server, client.tools.map(t => t.name));
  assert.equal(client.tools.length, 8);
  async function call(name: string, args: Record<string, unknown> = {}) {
    const { data, durationMs, error } = await client.call(name, args);
    assert(data, name + ' ' + error?.message);
    const order = data.code === 'PLACED' ? placementResult.parse(data) : undefined;
    const value = order?.code === 'PLACED' ? order.order : data;
    console.log(JSON.stringify({ name, ms: Math.round(durationMs), code: data.code,
      total: value.total, status: value.status, eta: value.eta_minutes, additional: data.additional_confirmation }));
    return data;
  }
  async function reject(name: string, args: Record<string, unknown>, code: string) {
    const result = await client.call(name, args);
    assert.equal(result.error?.code, code);
    console.log(JSON.stringify({ name, expectedRejection: result.error }));
  }
  const search = restaurantResults.parse(await call('search_restaurants', { restaurant_name: 'Chaat Hub 1' }));
  const menu = menuResult.parse(await call('get_menu', { restaurant_id: search.restaurants[0]!.restaurant.id }));
  console.log('Restaurant', menu.restaurant.name, 'menu size', menu.dishes.length);
  await reject('add_to_cart', { dish_id: 'D0002' }, 'DIET');
  await reject('add_to_cart', { dish_id: 'D0010' }, 'ALLERGEN');
  await reject('place_order', { confirmation_id: randomUUID() }, 'INVALID_CONFIRMATION');
  await call('add_to_cart', { dish_id: 'D0001' });
  const cart = cartResult.parse(await call('view_cart'));
  const line_id = cart.items[0]!.line_id;
  await call('add_to_cart', { action: 'set', line_id, quantity: 2 });
  const first = previewResult.parse(await call('preview_order'));
  assert.equal(first.total, 686);
  // These are scripted approvals for a fresh demonstration identity.
  const placed = placementResult.parse(await call('place_order', { confirmation_id: first.confirmation_id }));
  assert.equal(placed.code, 'PLACED');
  const ref = { order_id: placed.order.order_id };
  assert.equal((await call('track_order', ref)).total, 686);
  assert.equal((await call('cancel_order', ref)).status, 'CANCELLED');
  await call('add_to_cart', { dish_id: 'D0001', quantity: 5 });
  await call('add_to_cart', { dish_id: 'D0004' });
  const { confirmation_id, total } = previewResult.parse(await call('preview_order'));
  assert.equal(total, 2001);
  const challenge = placementResult.parse(await call('place_order', { confirmation_id }));
  assert.equal(challenge.code, 'RECONFIRM_REQUIRED');
  assert.deepEqual(await call('place_order', { confirmation_id }), challenge);
  const second = { confirmation_id, second_token: challenge.second_token };
  assert.equal((await call('place_order', second)).code, 'PLACED');
  await reject('place_order', second, 'USED_CONFIRMATION');
} finally {
  await client.close();
}

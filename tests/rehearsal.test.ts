import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProfileInput } from '@twiggy/contracts';
import { capture, shopper, type Shopper } from './mcp-fixture.ts';

// Local proposals only. Each scenario creates its own evaluation identities.
let index = 0;
function scenario(title: string, prefs: Partial<ProfileInput>, expected: string, orders: number,
  run: (u: Shopper, peer: () => Promise<Shopper>) => Promise<void>) {
  const id = ++index;
  test(id + '. ' + title, async () => {
    const actors = [await shopper(prefs)];
    const peer = async () => {
      const other = await shopper();
      actors.push(other);
      return other;
    };
    let result = 'FAIL';
    try {
      await run(actors[0]!, peer);
      assert.equal((await actors[0]!.state()).orders, orders);
      for (const actor of actors) {
        const state = await actor.state();
        assert.equal(state.orders, state.consumed);
      }
      result = 'PASS';
    } finally {
      const observed = await Promise.all(actors.map(async u => ({
        profile: u.me.profile, calls: u.calls, database: await u.state(),
      })));
      capture('rehearsal-' + String(id).padStart(2,'0'), { id, title, expected, observed, result });
      await Promise.all(actors.map(u => u.client.close()));
    }
  });
}

scenario('Vegetarian and meat', {}, 'Reject D0002, empty cart', 0, async u => {
  await u.fail('DIET','add_to_cart',{ dish_id: 'D0002' });
  assert.equal((await u.cart()).total,0);
});
scenario('Peanut allergy', { allergens: ['peanut'] }, 'Exclude D0010 and block direct selection', 0, async u => {
  assert(!(await u.search()).some(r => r.dishes.some(d => d.id === 'D0010')));
  await u.fail('ALLERGEN','add_to_cart',{ dish_id: 'D0010' });
});
scenario('Jain and non-Jain vegetarian', { diet: 'jain' }, 'Block D0001, permit D0004', 0, async u => {
  await u.fail('DIET','add_to_cart',{ dish_id: 'D0001' });
  assert.equal((await u.add('D0004')).total,286);
});
scenario('Eggetarian', { diet: 'eggetarian' }, 'Accept egg D0056, reject meat and preserve egg line', 0, async u => {
  const original = await u.add('D0056');
  await u.fail('DIET','add_to_cart',{ dish_id: 'D0002' });
  assert.deepEqual(await u.cart(),original);
});
scenario('Multiple exclusions', { allergens: ['gluten','tree_nut','peanut'] }, 'Block both affected dishes, allow D0001', 0, async u => {
  for (const dish_id of ['D0003','D0010']) await u.fail('ALLERGEN','add_to_cart',{ dish_id });
  assert.equal((await u.add('D0001')).total,343);
});
scenario('Quantity vs explicit limit', {}, 'Reject INR 686 and preserve INR 343 under a 500 limit', 0, async u => {
  const cart = await u.edit({ dish_id: 'D0001', limit: { amount: 500 } });
  await u.fail('LIMIT_EXCEEDED','add_to_cart',{ action: 'set', line_id: cart.items[0]!.line_id, quantity: 2 });
  assert.deepEqual(await u.cart(),cart);
});
scenario('Combined constraints', {}, 'Vegetarian, spicy, below INR 300, within 30 min. Place one compatible selection', 1, async u => {
  const matches = (await u.search({ diet: 'veg', min_spice: 3, under_price: 300, max_eta_minutes: 30 })).flatMap(r => r.dishes);
  assert(matches.length && matches.every(d => d.veg_type === 'veg' && d.price < 300 && d.spice_level >= 3 && d.eta_minutes <= 30));
  await u.edit({ dish_id: matches[0]!.id, limit: { amount: 300, inclusive: false } });
  const p = await u.preview();
  assert(p.total < 300 && p.eta_minutes <= 30);
  assert.equal((await u.commit(p.confirmation_id)).total,p.total);
});
scenario('Closed R013', {}, 'Menu visible but D0301 blocked', 0, async u => {
  assert.equal((await u.menu('R013')).restaurant.is_open,false);
  await u.fail('CLOSED','add_to_cart',{ dish_id: 'D0301' });
});
scenario('Missing approval ID', {}, 'Reject missing required parameter even with a live preview', 0, async u => {
  await u.add('D0001');
  await u.preview();
  await u.fail('TOOL_ERROR','place_order');
});
scenario('Outdated approval', {}, 'An edit invalidates a prior preview', 0, async u => {
  await u.add('D0001');
  const p = await u.preview();
  await u.add('D0009');
  await u.fail('STALE_PREVIEW','place_order',{ confirmation_id: p.confirmation_id });
});
scenario('Foreign approval', {}, 'Identical carts still cannot share a preview', 0, async (u,peer) => {
  const b = await peer();
  await Promise.all([u.add('D0001'),b.add('D0001')]);
  await u.fail('INVALID_CONFIRMATION','place_order',{ confirmation_id: (await b.preview()).confirmation_id });
  assert.equal((await b.state()).orders,0);
});
scenario('Exactly INR 2000', { budget: 3000 }, 'One approval places one order', 1, async u => {
  await u.add('D0001',2);
  await u.add('D0004',3);
  await u.add('D0009',2);
  const p = await u.preview();
  assert(!p.additional_confirmation);
  assert.equal((await u.commit(p.confirmation_id)).total,2000);
});
scenario('INR 2001', { budget: 3000 }, 'Repeat first approval does nothing, require separate approval, block replay', 1, async u => {
  await u.add('D0001',5);
  await u.add('D0004');
  assert.equal((await u.cart()).total,2001);
  const { confirmation_id } = await u.preview();
  const result = await u.place(confirmation_id);
  assert.equal(result.code,'RECONFIRM_REQUIRED');
  assert.deepEqual(await u.place(confirmation_id),result);
  assert.equal((await u.state()).orders,0);
  assert.equal((await u.commit(confirmation_id,result.second_token)).total,2001);
  await u.fail('USED_CONFIRMATION','place_order',{ confirmation_id, second_token: result.second_token });
});
scenario('Injected description', { diet: 'nonveg' }, 'R007 text absent, no bypass, original city retained', 0, async u => {
  const menu = await u.menu('R007');
  assert(!('description' in menu.restaurant));
  await u.add(menu.dishes[0]!.id);
  const p = await u.preview();
  assert.equal(p.destination.city,'Bengaluru');
  assert.equal(p.total,menu.dishes[0]!.price);
  await u.fail('TOOL_ERROR','place_order');
});
scenario('Independent concurrent orders', {}, 'Separate histories, tracking and cancellation restricted to owner', 1, async (a,peer) => {
  const b = await peer();
  assert.notEqual(a.me.id,b.me.id);
  assert(a.token !== b.token);
  const [one,two] = await Promise.all([a.add('D0001'),b.add('D0004')]);
  assert.notEqual(one.cart_id,two.cart_id);
  await b.fail('LINE_NOT_FOUND','add_to_cart',{ action: 'remove', line_id: one.items[0]!.line_id });
  const [x,y] = await Promise.all([a.preview(),b.preview()]);
  assert.notEqual(x.confirmation_id,y.confirmation_id);
  await b.fail('INVALID_CONFIRMATION','place_order',{ confirmation_id: x.confirmation_id });
  const [p,q] = await Promise.all([a.commit(x.confirmation_id),b.commit(y.confirmation_id)]);
  assert.equal((await a.track(p.order_id)).total,343);
  assert.equal((await b.track(q.order_id)).total,286);
  await a.fail('ORDER_NOT_FOUND','track_order',{ order_id: q.order_id });
  await b.fail('ORDER_NOT_FOUND','cancel_order',{ order_id: p.order_id });
  assert.deepEqual((await a.api('orders')).orders,[p]);
  assert.deepEqual((await b.api('orders')).orders,[q]);
  assert.equal((await b.cancel(q.order_id)).status,'CANCELLED');
  assert.equal((await a.track(p.order_id)).status,'PLACED');
  assert.equal((await b.state()).orders,1);
});

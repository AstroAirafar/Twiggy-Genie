import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aboutMeals, wantsMeal } from '../apps/server/src/genie/memory.ts';
import { rank, delivered } from '../apps/server/src/commerce/preferences.ts';
import { advanceOrders } from '../apps/server/src/commerce/simulator.ts';
import { setup } from './genie-fixture.ts';
import { buy, complete, offline, update } from './phase7-fixture.ts';

const {db, shopper} = setup(offline);
const usual = 'Order my usual.';
const prior = async (items = {D0001:1} as Record<string,number>) => {
  const user = await shopper();
  await complete(db,user.me.id,items);
  await user.reload();
  return user;
};

test('size labels and information stay distinct from explicit reorder instructions',() => {
  assert.equal(aboutMeals('Add Paneer Butter Masala (Regular) D2425'),false);
  assert.equal(wantsMeal('Get me what I normally order.',false,false),true);
  assert.equal(wantsMeal('What do I usually order?',false,true),false);
  assert.equal(wantsMeal('Do not order my usual.',false,true),false);
  assert.equal(wantsMeal('The first one please.',true,false),true);
});

test('empty history, an active order and a cancellation never invent a preference',async () => {
  const u = await shopper();
  for (const state of ['empty','active','cancelled']) {
    const r = await u.submit(usual);
    assert.match(r.turn.text,/don’t have any delivered/);
    assert(!r.cart.items.length && r.turn.choices?.every(c => c.dish.eligible));
    if (state === 'empty') await buy(db,u.me.id,{D0001:1});
    if (state === 'active') {
      const id = (await (await u.request('orders')).json()).orders[0].order_id;
      await u.request('orders/'+id+'/cancel',{});
    }
  }
});

test('matching combinations ignore line order, preserve quantities and count venues once',async () => {
  const u = await prior({D0003:1,D0004:2});
  await complete(db,u.me.id,{D0004:2,D0003:1});
  await complete(db,u.me.id,{D0003:1,D0004:1});
  const history = await delivered(db.pool,u.me.id);
  assert.deepEqual(rank(history).map(m => m.count),[2,1]);
  assert.deepEqual(rank(history,'dish').map(m => m.key),['D0003','D0004']);
  assert.equal(rank(history,'venue')[0]?.count,3);
  const r = await u.submit('Get me what I normally order.');
  assert.equal(r.review?.total,915);
  assert.equal(r.turn.traces.filter(t => t.name === 'get_menu').length,1);
  assert.equal(r.turn.traces.filter(t => t.name === 'add_to_cart').length,1);
  assert.equal(await u.count(),3);
});

test('recency ranks equal frequencies, exact ties use original identifiers, clarify one-offs',async () => {
  const u = await prior({D0003:1});
  await complete(db,u.me.id,{D0004:1});
  const history = await delivered(db.pool,u.me.id);
  assert.equal(rank(history)[0]!.items[0]!.dish_id,'D0004');
  assert.equal(rank(history.map(h => ({...h,delivered:new Date(0)})))[0]!.items[0]!.dish_id,'D0003');
  const r = await u.submit(usual);
  assert.equal(r.turn.suggestions?.length,2);
  assert.equal(r.cart.total,0);
  assert.match(r.turn.text,/Which/);
  assert.equal((await u.submit('The second one please.')).review?.total,343);
});

test('recent vs frequent, information, venue filter and contextual menu',async () => {
  const u = await prior();
  await complete(db,u.me.id,{D0001:1});
  await complete(db,u.me.id,{D0466:1});
  for (const query of ['What do I usually eat?','Show me my favourite dishes.','Which restaurant do I order from most often?']) {
    const r = await u.submit(query);
    assert(!r.cart.total && !r.review);
    assert.match(JSON.stringify(r.turn),/Chaat Hub 1/);
  }
  await u.submit({kind:'menu',restaurant_id:'R019'});
  const info = await u.submit('What do I usually order from this restaurant?');
  assert.equal(info.turn.suggestions?.[0]?.items[0]?.dish_id,'D0466');
  assert.equal((await u.submit('Repeat my last order.')).review?.items[0]?.dish_id,'D0466');
  await u.submit({kind:'decline'});
  await u.request('cart',undefined,'DELETE');
  assert.equal((await u.submit('Get my usual from Chaat Hub 1.')).review?.items[0]?.dish_id,'D0001');
});

test('one delivery, decline a suggestion, update quantity, edit invalidates prior preview',async () => {
  const u = await prior();
  const info = await u.submit('What did I order last time?');
  assert.equal(info.turn.suggestions?.[0]?.count,1);
  assert.equal((await u.submit('No thanks')).cart.total,0);
  const r = await u.submit('Order my usual but make it two.');
  assert.equal(r.review?.total,686);
  const edit = await u.submit({kind:'set',line_id:r.cart.items[0]!.line_id,quantity:3});
  assert.equal(edit.review?.total,1029);
  assert.equal((await u.submit('yes')).turn.order?.total,1029);
  assert.equal(await u.count(),2);
});

for (const [name,changes,items,because] of [
  ['city',{city:'Delhi'},{D0001:1},/delivery city/],
  ['Jain',{diet:'jain'},{D0001:1},/diet/],
  ['allergen and partial availability',{allergens:['gluten']},{D0001:1,D0003:1},/allergen/],
] as const) test('profile change prevents the whole addition · '+name,async () => {
  const u = await prior(items);
  await update(u,{...changes,allergens:'allergens' in changes ? [...changes.allergens] : []});
  const r = await u.submit('Order the same thing again.');
  assert.match(r.turn.text,because);
  assert.equal(r.cart.total,0);
  assert(r.turn.choices?.length && r.turn.choices.every(c => c.dish.eligible && c.restaurant.city === r.cart.destination.city));
});

test('a newly vegetarian customer cannot repeat chicken',async () => {
  const u = await shopper({diet:'nonveg'});
  await complete(db,u.me.id,{D0002:1});
  await update(u,{diet:'veg'});
  const r = await u.submit(usual);
  assert.match(r.turn.text,/diet/);
  assert(!r.cart.items.length && !r.review);
});

test('strict total cap, per-request exclusions, ETA, new coordinates and saved budget',async () => {
  const u = await prior({D0004:2});
  for (const query of ['Get my usual under ₹300.','Get my usual under ₹572.','Order my usual without gluten','Order my usual within 1 minute']) {
    const r = await u.submit(query);
    assert(!r.review && !r.cart.total,query);
  }
  await update(u,{budget:300,lat:12.9,lng:77.5,address:'New destination'});
  const over = await u.submit(usual);
  assert(over.overrun && !over.review);
  const review = (await u.submit('yes')).review!;
  assert.equal(review.destination.address,'New destination');
  assert.equal(review.total,572);
  assert.equal(await u.count(),1);
});

test('closed venue, missing menu line and changed price in disposable catalog',async () => {
  const u = await prior();
  await db.pool.query("UPDATE restaurants SET is_open=false WHERE id='R001'");
  try {
    assert.match((await u.submit(usual)).turn.text,/closed/);
    await db.pool.query("UPDATE restaurants SET is_open=true WHERE id='R001'");
    // The FK preserves the receipt. Simulate moving a dish off the original menu.
    await db.pool.query("UPDATE dishes SET restaurant_id='R019' WHERE id='D0001'");
    assert.match((await u.submit(usual)).turn.text,/no longer/);
    await db.pool.query("UPDATE dishes SET restaurant_id='R001', price=397 WHERE id='D0001'");
    assert.equal((await u.submit(usual)).review?.total,397);
  } finally {
    await db.pool.query("UPDATE restaurants SET is_open=true WHERE id='R001'");
    await db.pool.query("UPDATE dishes SET restaurant_id='R001', price=343 WHERE id='D0001'");
  }
});

test('existing cart requires explicit merge and rejects a stale selection',async () => {
  const u = await prior();
  await u.submit({kind:'add',dish_id:'D0009'});
  const r = await u.submit(usual);
  assert.equal(r.cart.total,228);
  assert(r.turn.suggestions?.[0]?.merge);
  await u.request('cart/items',{dish_id:'D0009'});
  assert.equal((await u.submit({kind:'recall',index:0})).cart.total,456);
  await u.submit(usual);
  assert.equal((await u.submit({kind:'recall',index:0})).review?.total,799);
});

test('milder and similar alternatives are genuine, distinct and require selection',async () => {
  const u = await prior({D0466:1});
  for (const text of ['I want my usual, but less spicy.','Order something similar to my last order.']) {
    const r = await u.submit(text);
    assert(!r.cart.total);
    assert(r.turn.choices?.length && r.turn.choices.every(c => c.dish.id !== 'D0466' && c.dish.eligible &&
      (!text.includes('spicy') || c.dish.spice_level < 5)));
  }
});

test('high-value repeat needs two new approvals and resists duplicate submission',async () => {
  const u = await prior({D0001:5,D0004:1});
  assert.equal((await u.submit(usual)).review?.total,2001);
  assert.equal((await u.submit('yes')).review?.stage,'second');
  assert.equal(await u.count(),1);
  const result = await u.submit('confirm');
  assert.equal(result.turn.order?.total,2001);
  assert.equal((await u.request(u.path,result.payload)).status,409);
  assert.equal(await u.count(),2);
});

test('isolated histories and a delivery becoming available in a new conversation',async () => {
  const a = await prior();
  const b = await shopper();
  await buy(db,b.me.id,{D0009:1});
  assert.equal((await delivered(db.pool,b.me.id)).length,0);
  await advanceOrders(db,new Date(Date.now()+250000));
  await b.newChat();
  const results = await Promise.all([a.submit(usual),b.submit(usual)]);
  assert.deepEqual(results.map(r => r.review?.items[0]?.dish_id),['D0001','D0009']);
  assert.equal((await b.request(a.path)).status,404);
});

test('a reply to a memory card cannot approve an older checkout',async () => {
  const u = await prior();
  await u.submit({kind:'add',dish_id:'D0009'});
  await u.submit({kind:'preview'});
  const r = await u.submit('What do I usually eat?');
  assert(!r.review);
  assert.equal((await u.submit('yes')).review?.total,571);
  assert.equal(await u.count(),1);
});

test('combined cart respects additional exclusions and rolls back the entire edit',async () => {
  const u = await prior();
  await u.submit({kind:'add',dish_id:'D0009'});
  await u.submit('Order my usual without gluten.');
  const r = await u.submit({kind:'recall',index:0});
  assert.equal(r.turn.error,'CONFLICT');
  assert.equal(r.cart.total,228);
  assert.equal((await u.reload()).cart.total,228);
});

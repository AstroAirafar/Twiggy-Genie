import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Turn } from '@twiggy/contracts/genie';
import { setup } from './genie-fixture.ts';
import { complete, lifecycle, observe, update, type Shopper } from './phase7-fixture.ts';
import { delivered } from '../apps/server/src/commerce/preferences.ts';
import { advanceOrders, startSimulator } from '../apps/server/src/commerce/simulator.ts';

const step = 700;
const {db,shopper} = setup(undefined,step);
function record(turn:Turn) {
  console.log('Journey',JSON.stringify({message:turn.message,text:turn.text,tools:turn.traces.map(t=>t.name),metrics:turn.metrics}));
  assert(!turn.error,turn.error);
  assert.equal(turn.metrics.meteredCalls,turn.metrics.modelCalls);
}
const user = () => shopper({},record);
const finish = () => advanceOrders(db,new Date(Date.now()+300000));
const approve = { kind:'approve' } as const;
async function place(u:Shopper) {
  const r = await u.submit(approve);
  assert(r.turn.order);
  return r.turn.order;
}
async function usual(u:Shopper, text = 'Order my usual.') {
  const r = await u.submit(text);
  assert(r.turn.metrics.modelCalls && r.review,r.turn.text);
  assert(r.turn.traces.some(t => t.name === 'get_menu'));
  assert(r.turn.traces.some(t => t.name === 'add_to_cart'));
  assert(r.turn.traces.some(t => t.name === 'preview_order'));
  return r.review;
}

test('A · placed separately with a new approval after delivery and a new chat',async () => {
  const u = await user();
  await u.submit({kind:'add',dish_id:'D0001'});
  await u.submit({kind:'preview'});
  const first = await place(u);
  await finish();
  await u.newChat();
  assert.equal((await usual(u,'Repeat my last order.')).total,343);
  assert.equal(await u.count(),1);
  assert.notEqual((await place(u)).order_id,first.order_id);
  assert.equal(await u.count(),2);
});

test('B · frequency outranks recency, conversational edit then live delivery',async t => {
  const u = await user();
  for (const dish of ['D0001','D0001','D0009']) await complete(db,u.me.id,{[dish]:1});
  const info = await u.submit('What do I usually eat?');
  assert.equal(info.turn.suggestions?.[0]?.count,2);
  assert.match(info.turn.text,/2 times/);
  assert(!info.cart.total);
  assert.equal((await usual(u,'Get me what I normally order.')).total,343);
  const changed = await u.submit('Make it two.');
  assert.equal(changed.review?.total,686);
  const s = await observe(await u.stream());
  t.after(s.close);
  await s.next();
  const order = await place(u);
  const stop = startSimulator(db,step);
  t.after(stop);
  const events = [];
  while (events.length < 5) events.push(...await s.next());
  assert.deepEqual(events.map(e => e.status),lifecycle);
  assert(events.every(e=>e.order_id === order.order_id));
});

test('C · changed diet blocks previously eligible chicken',async () => {
  const u = await shopper({diet:'nonveg'},record);
  await complete(db,u.me.id,{D0002:1});
  await update(u,{diet:'veg'});
  const r = await u.submit('Order the same thing again.');
  assert.match(r.turn.text,/diet/);
  assert(r.turn.choices?.length && r.turn.choices.every(c=>c.dish.veg_type === 'veg'));
  assert(!r.cart.total && !r.review);
});

test('D · added gluten allergy blocks a remembered dish',async () => {
  const u = await user();
  await complete(db,u.me.id,{D0004:1});
  await update(u,{allergens:['gluten']});
  const r = await u.submit('Get my usual from Chaat Hub 1.');
  assert.match(r.turn.text,/allergen/);
  assert(!r.cart.total && !r.review);
  assert.equal(await u.count(),1);
});

test('E · new placement progresses without any more turns and enters memory',async t => {
  const u = await user();
  const s = await observe(await u.stream());
  t.after(s.close);
  await s.next();
  const add = await u.submit('Add D0001 to my cart.');
  assert.equal(add.cart.total,343);
  await u.submit({kind:'preview'});
  const order = await place(u);
  const stop = startSimulator(db,step);
  t.after(stop);
  const events = [];
  while (events.length < 5) events.push(...await s.next());
  assert.deepEqual(events.map(e=>e.status),lifecycle);
  assert.equal((await u.reload()).revision,3);
  assert.equal((await delivered(db.pool,u.me.id))[0]!.id,order.order_id);
  console.log('Automatic',JSON.stringify(events.map(({status,occurred_at})=>({status,occurred_at}))));
  const track = await u.submit('Where is my order now? Please check its status.');
  assert.equal(track.turn.order?.status,'DELIVERED');
  assert(track.turn.traces.some(t=>t.name === 'track_order'));
});

test('G · two simultaneous authenticated customers with separate recommendations and streams',async t => {
  const users = await Promise.all([user(),user()]);
  const dishes = ['D0001','D0004'];
  for (const [i,u] of users.entries()) await complete(db,u.me.id,{[dishes[i]!]:1});
  await Promise.all(users.map(async (u,i) => {
    const stream = await observe(await u.stream());
    t.after(stream.close);
    await stream.next();
    const r = await usual(u,'Order my usual but make it two.');
    assert.equal(r.items[0]?.dish_id,dishes[i]);
    assert.equal(r.items[0]?.quantity,2);
    const o = await place(u);
    const events = await stream.next();
    assert.deepEqual(events.map(e=>e.order_id),[o.order_id]);
    assert.equal((await u.request(users[1-i]!.path)).status,404);
  }));
});

test('H · pushed cancellation stays terminal and contributes no preference',async t => {
  const u = await user();
  const s = await observe(await u.stream());
  t.after(s.close);
  await s.next();
  await u.submit('Add D0009 to my cart.');
  await u.submit({kind:'preview'});
  await place(u);
  assert.equal((await s.next())[0]?.status,'PLACED');
  const cancel = await u.submit({kind:'cancel'});
  assert.equal(cancel.turn.order?.status,'CANCELLED');
  assert.equal((await s.next())[0]?.status,'CANCELLED');
  await finish();
  assert.equal((await u.submit({kind:'track'})).turn.order?.events.length,2);
  assert.equal((await delivered(db.pool,u.me.id)).length,0);
});

test('I · two independent approvals above ₹2,000 create exactly one more order',async () => {
  const u = await user();
  await complete(db,u.me.id,{D0001:5,D0004:1});
  const preview = await usual(u);
  assert.equal(preview.total,2001);
  assert.equal(preview.items.length,2);
  assert.equal((await u.submit(approve)).review?.stage,'second');
  assert.equal(await u.count(),1);
  assert.equal((await place(u)).total,2001);
  assert.equal(await u.count(),2);
});

test('conversational clarification, restaurant, favourite dishes, limits and alternatives',async () => {
  const u = await user();
  for (const dish of ['D0001','D0466']) await complete(db,u.me.id,{[dish]:1});
  const tie = await u.submit('Order my usual.');
  assert.equal(tie.turn.suggestions?.length,2);
  assert(!tie.cart.total);
  assert.equal((await usual(u,'The first one please.')).items[0]?.dish_id,'D0466');
  await u.submit({kind:'decline'});
  await u.request('cart',undefined,'DELETE');
  for (const query of ['Show me my favourite dishes.','Which restaurant do I order from most often?',
    'What did I order last time?','Get my usual from Royal Co 19 under ₹300.',
    'Order something similar to my last order.','I want my usual from Royal Co 19, but less spicy.']) {
    const result = await u.submit(query);
    assert.equal(result.cart.total,0);
    if (/restaurant/.test(query)) {
      assert.match(result.turn.text,/Chaat Hub 1/);
      assert.match(result.turn.text,/Royal Co 19/);
    }
    if (/favourite/.test(query)) assert.equal(result.turn.suggestions?.length,2);
    if (/last time/.test(query)) assert.equal(result.turn.suggestions?.[0]?.items[0]?.dish_id,'D0466');
    if (/spicy|similar|under/.test(query)) assert(result.turn.choices?.length,result.turn.text);
    if (/spicy/.test(query)) assert(result.turn.choices!.every(c=>c.dish.spice_level<5));
  }
});

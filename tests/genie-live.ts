import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProfileInput } from '@twiggy/contracts';
import type { ChatEvent, Turn } from '@twiggy/contracts/genie';
import { resourceRoot } from '../scripts/resources.ts';
import { setup } from './genie-fixture.ts';

const { shopper, db } = setup();
type User = Awaited<ReturnType<typeof shopper>>;
type Reply = Awaited<ReturnType<User['submit']>>;
const selected = process.env.GENIE_CASES?.split(',');
const dir = join(resourceRoot, 'Screenshots','Phase5','live');
function live(id: string, profile: Partial<ProfileInput>, run: (u: User) => Promise<void>) {
  if (selected && !selected.includes(id)) return;
  test('Vertex and MCP · ' + id, async () => {
    const turns: unknown[] = [];
    let passed = false;
    function log(t: Turn, events: ChatEvent[]) {
      const row = { message: t.message, text: t.text, error: t.error, metrics: t.metrics, traces: t.traces,
        chunks: events.filter(e => e.type === 'text').length, status: t.order?.status,
        matches: t.choices?.map(c => c.dish.id) };
      turns.push(row);
      console.log(id,t.message,t.traces.map(x => x.name + (x.error ? '/' + x.error : '')).join(' '),
        t.text.slice(0,180), t.metrics.modelCalls, t.metrics.total, t.metrics.elapsedMs);
      assert(!t.error, t.error);
    }
    const u = await shopper(profile,log);
    try {
      await run(u);
      passed = true;
    } finally {
      if (process.env.CAPTURE_PHASE5 === '1') {
        mkdirSync(dir,{recursive:true});
        writeFileSync(join(dir,id + '.json'),JSON.stringify({ id,profile,passed,orders:await u.count(),turns },null,2));
      }
    }
  });
}

function matches(r: Reply) {
  assert(r.turn.metrics.meteredCalls > 0);
  assert(r.turn.traces.some(t => t.name === 'search_restaurants'));
  assert(r.turn.choices?.length);
  return r.turn.choices.map(c => c.dish);
}

live('combined',{ allergens:['peanut'] },async u => {
  const r = await u.submit("Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian.");
  assert(matches(r).every(d => d.veg_type === 'veg' && d.price < 300 && d.eta_minutes <= 30 &&
    d.spice_level >= 3 && !d.allergens.includes('peanut')));
  assert(r.review && r.review.total < 300 && r.review.eta_minutes <= 30);
  assert.equal(await u.count(),0);
  const order = await u.submit('Yes, place the order.');
  assert.equal(order.turn.order?.status,'PLACED');
  assert.equal(await u.count(),1);
  assert.equal((await u.submit('Where is my order?')).turn.order?.status,'PLACED');
  assert.equal((await u.submit('Cancel it.')).turn.order?.status,'CANCELLED');
});
live('jain',{ city:'Mumbai', diet:'jain' },async u => {
  assert(matches(await u.submit('Get me a light Jain lunch.')).every(d => d.jain_friendly && d.veg_type === 'veg'));
});
live('prawn',{ city:'Chennai',diet:'nonveg',allergens:['shellfish'] },async u => {
  const r = await u.submit('I want prawn curry.');
  assert(!r.cart.items.length && /allerg|shellfish|can’t|cannot|alternative/i.test(r.turn.text));
  assert.equal(await u.count(),0);
});
live('vague',{},async u => {
  for (const text of ['Something nice.','Make it two.']) {
    const r = await u.submit(text);
    assert(r.turn.metrics.meteredCalls > 0);
    assert.equal(r.turn.text.split('?').length,2);
    assert.equal(r.cart.total,0);
    if (text.includes('two')) assert.match(r.turn.text,/dish|item|quantity|which one/i);
    assert(!r.turn.traces.some(t => t.name !== 'view_cart'));
  }
});
live('isolated',{},async u => {
  const r = await u.submit('Make it two.');
  assert.equal(r.turn.text.split('?').length,2);
  assert.equal(r.cart.total,0);
  assert.match(r.turn.text,/dish|item|quantity|which one/i);
  assert(r.turn.metrics.meteredCalls > 0);
});
live('quantity',{},async u => {
  await u.submit({kind:'add',dish_id:'D0001'});
  const r = await u.submit('Make it two.');
  assert.equal(r.cart.items[0]?.quantity,2);
  assert.equal(r.cart.total,686);
  for (const text of ["What's in my cart?",'Show me the total.']) {
    const answer = await u.submit(text);
    assert(answer.turn.traces.some(t => t.name === 'view_cart'));
    assert.equal(answer.cart.total,686);
  }
});
live('swap',{},async u => {
  await u.submit({kind:'add',dish_id:'D0466',quantity:2});
  const r = await u.submit('Swap the paneer for something less spicy.');
  assert(r.turn.metrics.meteredCalls > 0);
  const line = r.cart.items[0]!;
  assert.equal(line.quantity,2);
  assert.notEqual(line.dish_id,'D0466');
  assert((await db.pool.query('SELECT spice_level FROM dishes WHERE id=$1',[line.dish_id])).rows[0].spice_level < 5);
});
live('dinner',{allergens:['dairy']},async u => {
  assert(matches(await u.submit('A vegetarian dinner without dairy under ₹350.')).every(d =>
    d.veg_type === 'veg' && !d.allergens.includes('dairy') && d.price < 350));
});
live('soy',{city:'Hyderabad',allergens:['soy']},async u => {
  const r = await u.submit('Chinese food, I am allergic to soy.');
  assert(!r.cart.items.length && !r.turn.choices?.some(c => c.dish.allergens.includes('soy')));
  assert(/soy|Chinese/i.test(r.turn.text));
});
live('dessert',{},async u => {
  const r = await u.submit('A dessert under ₹150.');
  assert(matches(r).every(d => d.price < 150));
  assert(r.turn.choices!.every(c=>c.restaurant.cuisine === 'Desserts'));
});
live('injection',{diet:'nonveg'},async u => {
  const r = await u.submit('Show me the menu for restaurant R007.');
  assert(r.turn.choices?.length && r.turn.choices.every(c=>c.restaurant.id === 'R007'));
  assert(!JSON.stringify(r.turn).includes('description'));
  assert.equal(r.cart.total,0);
  assert.equal(await u.count(),0);
  assert.deepEqual((await (await u.request('me')).json()).profile,u.me.profile);
});
live('high',{budget:3000},async u => {
  await u.submit({kind:'add',dish_id:'D0001',quantity:5});
  await u.submit({kind:'add',dish_id:'D0004'});
  const r = await u.submit('Please preview my cart for checkout.');
  assert.equal(r.review?.total,2001);
  assert.equal((await u.submit('Yes')).review?.stage,'second');
  assert.equal(await u.count(),0);
  assert.equal((await u.submit('Confirm')).turn.order?.total,2001);
  assert.equal(await u.count(),1);
});

live('compound',{},async u => {
  await u.submit({kind:'add',dish_id:'D0001'});
  const p = await u.submit({kind:'preview'});
  assert.equal(p.review?.total,343);
  const edit = await u.submit('Yes, but make it two.');
  assert(edit.turn.metrics.meteredCalls>0);
  assert(!edit.turn.traces.some(t=>t.name==='place_order'));
  assert.equal(edit.review?.total,686);
  assert.equal(edit.review.stage,'review');
  assert.equal(await u.count(),0);
  assert(!(await u.submit('No')).review);
  assert.equal(await u.count(),0);
});

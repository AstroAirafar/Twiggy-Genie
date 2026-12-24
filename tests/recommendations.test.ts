import {test} from 'node:test';
import assert from 'node:assert/strict';
import {periodAt,recommendation} from '../apps/server/src/genie/context.ts';
import {findMatches} from '../apps/server/src/commerce/catalog.ts';
import {setup} from './genie-fixture.ts';
import {complete,offline} from './phase7-fixture.ts';
import {locations} from '../apps/server/src/genie/weather.ts';
const {db,shopper}=setup(offline);
const at=(hour:number)=>new Date('2026-01-01T'+String(hour).padStart(2,'0')+':00:00+05:30');
test('F · eight IST boundaries and real catalog ranking at controlled hours',async()=>{
  const u=await shopper({allergens:['peanut'],budget:300});
  const eligible=await findMatches(db.pool,u.me.id,{max_price:300});
  for(const [h,p] of [[0,'late night'],[5,'early morning'],[7,'breakfast'],[10,'late morning'],[12,'lunch'],
    [15,'afternoon'],[17,'evening snacks'],[19,'dinner'],[22,'late night']] as const){
    assert.equal(periodAt(at(h)),p);
    const r=recommendation('suggest','Bengaluru',[],undefined,at(h));
    const top=[...eligible].sort(r.compare)[0]!.dish;
    assert(top.eligible&&top.price<=300&&!top.allergens.includes('peanut'));
    assert(r.context.reasons[top.id]?.includes(p),p);
  }
});
test('rain, heat and user reports adjust eligible rankings independently of provider facts',async()=>{
  const u=await shopper();
  const items=await findMatches(db.pool,u.me.id,{});
  const w={at:Date.now(),temperature:33,feels:34,code:1,rain:0,condition:'hot'} as const;
  for(const [text,reason] of [['weather','lighter pick'],['rain','warm pick']] as const){
    const r=recommendation(text,'Bengaluru',[],w,at(8));
    const top=[...items].sort(r.compare)[0]!;
    assert(r.context.reasons[top.dish.id]?.includes(reason));
    assert.equal(r.context.reported,text==='rain'?'rainy':undefined);
    assert.equal(r.context.weather?.condition,'hot');
  }
});
test('H · weather unavailable, all six cities, Jain, profile and explicit exclusions, no automatic edits',async()=>{
  for(const city of Object.keys(locations) as (keyof typeof locations)[]){
    const u=await shopper({city,diet:'jain',allergens:['peanut'],budget:400});
    const t=await u.submit('Kuch breakfast bina dairy 350 ke andar dikhao');
    assert(t.turn.choices?.length,city);
    assert(!t.turn.context?.weather&&!t.cart.total);
    for(const {dish:d,restaurant:r} of t.turn.choices)
      assert(r.city===city&&r.is_open&&d.eligible&&d.price<=350&&d.jain_friendly&&!d.allergens.some(a=>['peanut','dairy'].includes(a)));
    await u.submit({kind:'add',dish_id:t.turn.choices[0]!.dish.id});
    assert((await u.submit({kind:'preview'})).review);
  }
});
test('explicit cuisine and requested time take priority, previously ordered items still need eligibility',async()=>{
  const u=await shopper();
  for(let i=0;i<4;i++)await complete(db,u.me.id,{D0001:1});
  const t=await u.submit('Suggest South Indian food for lunch');
  assert.equal(t.turn.context?.period,'lunch');
  assert(t.turn.choices?.length);
  assert(t.turn.choices.every(c=>c.restaurant.cuisine==='South Indian'));
  await db.pool.query("UPDATE restaurants SET is_open=false WHERE id='R001'");
  const fresh=await u.submit('What should I eat right now based on my usual order?');
  assert(fresh.turn.choices?.length&&!fresh.turn.choices.some(c=>c.dish.id==='D0001'));
});

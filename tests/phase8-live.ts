import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Turn,Metrics} from '@twiggy/contracts/genie';
import {setup} from './genie-fixture.ts';
import {complete,lifecycle,observe} from './phase7-fixture.ts';
import {advanceOrders} from '../apps/server/src/commerce/simulator.ts';
import {currentWeather,locations} from '../apps/server/src/genie/weather.ts';

process.env.WEATHER_ENABLED='true';
const {db,shopper}=setup();
function meter(metrics:Metrics){
  console.log('Meter',JSON.stringify(metrics));
  assert.equal(metrics.meteredCalls,metrics.modelCalls);
  assert(!metrics.providerErrors.length);
}
function record(turn:Turn){
  meter(turn.metrics);
  console.log('Result',turn.language,turn.choices?.length??0,turn.context?.period??'-',turn.order?.status??'-',turn.error??'ok');
  assert(!turn.error,turn.error);
}
test('real Open-Meteo readings in all six cities and warm cache',async()=>{
  let success=0;
  for(const city of Object.keys(locations) as Array<keyof typeof locations>){
    const start=performance.now(),w=await currentWeather(city),end=performance.now();
    assert.equal(await currentWeather(city),w);
    console.log('Weather',city,JSON.stringify(w),Math.round(end-start),'ms, cached', (performance.now()-end).toFixed(2),'ms');
    if(w)success++;
  }
  assert.equal(success,6);
});
test('A · English spoken-style request as text, modification, approval and SSE',async t=>{
  const u=await shopper({},record);
  const a=await u.submit('Show me vegetarian dosa under one thousand rupees');
  assert(a.turn.metrics.modelCalls&&a.turn.choices?.length);
  const d=a.turn.choices[0]!.dish;
  assert.match(d.name,/dosa/i);
  assert(d.eligible&&d.price<1000);
  await u.submit({kind:'add',dish_id:d.id});
  await u.submit({kind:'preview'});
  const b=await u.submit('Make it two.');
  assert.equal(b.review?.total,d.price*2);
  const stream=await observe(await u.stream());
  t.after(stream.close);
  await stream.next();
  const placed=await u.submit('Yes');
  assert.equal(placed.turn.order?.status,'PLACED');
  await advanceOrders(db,new Date(Date.now()+300000));
  const events=[];
  while(events.length<5)events.push(...await stream.next());
  assert.deepEqual(events.map(e=>e.status),lifecycle);
});
test('B · Hinglish order with allergy, spice, budget, deadline, modify and confirm',async()=>{
  const u=await shopper({},record);
  const r=await u.submit('Yaar spicy veg dikhaao, teen sau ke andar, peanut allergy hai, tees minute mein');
  assert(r.turn.metrics.modelCalls&&r.turn.choices?.length);
  assert.equal(r.turn.language,'mix');
  for(const {dish:d} of r.turn.choices)assert(d.eligible&&d.spice_level>=3&&d.price<=300&&d.eta_minutes<=30&&!d.allergens.includes('peanut'));
  const choice=r.turn.choices.find(c=>c.dish.price<=150);
  assert(choice);
  await u.submit({kind:'add',dish_id:choice.dish.id});
  assert.equal((await u.submit('Isko do kar do')).review?.items[0]?.quantity,2);
  assert.equal((await u.submit('Haan, order kar do')).turn.order?.status,'PLACED');
  assert.equal((await u.submit('Order kahan hai?')).turn.order?.status,'PLACED');
});
test('C/D · English, Romanized and Hindi in the same thread',async()=>{
  const u=await shopper({city:'Delhi',allergens:['peanut']},record);
  assert.equal((await u.submit('Suggest breakfast')).turn.language,'en');
  assert.equal((await u.submit('Bina moongfali kuch halka batao')).turn.language,'mix');
  const t=await u.submit('मुझे ₹५०० के अंदर शाकाहारी खाना चाहिए।');
  assert(t.turn.metrics.modelCalls&&t.turn.choices?.length);
  assert.match(t.turn.text,/विकल्प/);
  assert(t.turn.choices.every(c=>!c.dish.allergens.includes('peanut')&&c.dish.price<=500));
  const item=t.turn.choices.find(c=>c.dish.price<=250);
  assert(item);
  await u.submit({kind:'add',dish_id:item.dish.id});
  assert.equal((await u.submit('दो प्लेट कर दो।')).review?.total,item.dish.price*2);
  assert.equal((await u.submit('हाँ, ऑर्डर कर दो।')).turn.order?.status,'PLACED');
});
test('E · conflicting request is not silently substituted',async()=>{
  const u=await shopper({city:'Chennai',diet:'jain',allergens:['shellfish']},record);
  const t=await u.submit('Mujhe prawn curry mangwa do');
  assert(t.turn.choices?.length&&t.turn.choices.every(c=>c.dish.jain_friendly&&c.dish.eligible));
  assert(!t.cart.total&&!t.review);
});
test('F/G · contextual requests grounded in city catalog with real weather',async()=>{
  for(const [city,text,lang] of [
    ['Mumbai','Kuch breakfast ke liye batao, bina anda','mix'],
    ['Pune','दोपहर के लिए हल्का खाना दिखाओ','hi'],
    ['Hyderabad','Shaam ko kya khaun?','mix'],
    ['Chennai','A light dinner based on the weather','en'],
  ] as const){
    const u=await shopper({city,diet:'veg',budget:360,allergens:['peanut']},record);
    const t=await u.submit(text);
    assert.equal(t.turn.language,lang);
    assert(t.turn.metrics.modelCalls&&t.turn.choices?.length);
    for(const {dish:d,restaurant:r} of t.turn.choices)assert(r.city===city&&d.eligible&&r.is_open&&d.price<=360&&!d.allergens.includes('peanut'));
    assert(t.turn.context?.weather);
    assert(!t.cart.total);
  }
});
test('I · real history, time and current weather',async()=>{
  const u=await shopper({},record);
  for(let i=0;i<4;i++)await complete(db,u.me.id,{D0001:1});
  const t=await u.submit('What should I eat right now based on my usual food and weather?');
  assert(t.turn.context?.weather);
  assert(t.turn.choices?.some(c=>c.dish.id==='D0001'));
  assert(!t.cart.total);
});
test('M · Hinglish group request with weather and explicit participant selection',async()=>{
  const [a,b]=await Promise.all([shopper(),shopper({diet:'veg',allergens:['peanut']})]);
  const g=await (await a.request('groups',{nickname:'Host',name:'Friends'})).json();
  const path='groups/'+g.id;
  const joined=await (await b.request('groups/join',{nickname:'Guest',invite:g.invite})).json();
  const start=performance.now();
  const pick=await (await b.request(path+'/suggest',{text:'Aaj mausam ke hisaab se veg dikhao, bina peanut'})).json();
  meter({...pick.metrics,elapsedMs:Math.round(performance.now()-start)});
  assert(pick.weather&&pick.items.length&&pick.metrics.modelCalls);
  assert(!pick.items[0].allergens.includes('peanut'));
  const set=await (await b.request(path,{action:'set',version:joined.members.find((m:{mine:boolean})=>m.mine).version,
    dish_id:pick.items[0].id,quantity:1})).json();
  const close=await (await a.request(path,{action:'close',version:set.version})).json();
  const review=await (await a.request(path,{action:'preview',cart_version:close.version})).json();
  const done=await (await a.request(path,{action:'approve',confirmation_id:review.review.confirmation_id})).json();
  assert.equal(done.delivery.status,'PLACED');
  await advanceOrders(db,new Date(Date.now()+300000));
  assert.equal((await (await b.request(path)).json()).delivery.status,'DELIVERED');
});

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setup} from './genie-fixture.ts';
import {offline,complete} from './phase7-fixture.ts';
import {languageOf,parseWords} from '../apps/server/src/genie/language.ts';
const {db,shopper}=setup(offline);

test('quantities, price bounds, diets, allergens, spelling and deadlines',()=>{
  for(const [i,n] of ['ek','do','teen','chaar','paanch','chhe','saat','aath','nau','dus'].entries())
    assert.equal(parseWords(n+' plate dosa').quantity,i+1);
  for(const [text,n] of Object.entries({'do sau':200,'ढाई सौ':250,'teen sau':300,'पाँच सौ':500,hazaar:1000,'do hazaar':2000}))
    assert.deepEqual(parseWords(text+' ke andar').cap,{amount:n,inclusive:true});
  assert.deepEqual(parseWords('₹५०० से कम').cap,{amount:500,inclusive:false});
  assert.equal(parseWords('बिना प्याज़ लहसुन').f.diet,'jain');
  assert.equal(parseWords('sirf shakahari').f.diet,'veg');
  assert.equal(parseWords('हाँ, लेकिन दो प्लेट कर दो').set,2);
  assert.equal(parseWords('anda').f.veg_type,'egg');
  assert.equal(parseWords('non-veg').f.veg_type,'nonveg');
  assert.equal(parseWords('bilkul spicy nahi').f.max_spice,0);
  assert.equal(parseWords('zyada teekha').f.min_spice,4);
  for(const [text,n] of Object.entries({'aadha ghanta':30,'bees min':20,'tees minute':30,'ek ghanta':60}))
    assert.equal(parseWords(text).f.max_eta_minutes,n);
  for(const [text,a] of Object.entries({moongfali:'peanut',doodh:'dairy',gluten:'gluten',anda:'egg',soy:'soy',shellfish:'shellfish'}))
    assert.deepEqual(parseWords('bina '+text).f.exclude_allergens,[a]);
  for(const phrase of ['haan mat karna','haan, lekin quantity do kar do','maybe','confirm nahi','kar do','do','हाँ लेकिन रुको'])
    assert(!parseWords(phrase).approve);
  assert.equal(languageOf('Show me veg food'),'en');
  assert.equal(languageOf('Thoda kam tikha chaiye'),'mix');
});
test('B · Hinglish constraints, ordinal, quantity correction, confirmation and tracking through MCP',async()=>{
  const u=await shopper();
  const t=await u.submit('Bhai teekha veg teen sau ke andar dikhao, bina moongfali, tees minute mein');
  assert.equal(t.turn.language,'mix');
  assert(t.turn.choices?.length,t.turn.text);
  for(const {dish:d} of t.turn.choices) assert(d.eligible&&d.price<=300&&d.spice_level>=3&&!d.allergens.includes('peanut')&&d.eta_minutes<=30);
  assert((await u.submit('Pehla wala order kar do')).review);
  const more=await u.submit('Haan, lekin quantity do kar do');
  assert.equal(await u.count(),0);
  if(more.cart.items[0]!.unit_price*2>300)assert(more.turn.error);
  else assert.equal(more.review?.items[0]?.quantity,2);
  await u.submit('isko ek kar do');
  assert.equal((await u.submit('Haan, order kar do')).turn.order?.status,'PLACED');
  assert.equal((await u.submit('Mera order kahan tak pahuncha?')).turn.order?.status,'PLACED');
  await u.submit('Order cancel mat karna');
  assert.equal((await u.submit('Mera order kahan hai?')).turn.order?.status,'PLACED');
  assert.equal((await u.submit('Nahi, cancel karo')).turn.order?.status,'CANCELLED');
});
test('C/D · switch languages, retain choices, correct Hindi quantities, decline then place',async()=>{
  const u=await shopper({city:'Delhi',allergens:['peanut']});
  assert.equal((await u.submit('Show me breakfast')).turn.language,'en');
  assert.equal((await u.submit('Kuch veg dikhaao')).turn.language,'mix');
  const search=await u.submit('मुझे मूंगफली से एलर्जी है, शाकाहारी खाना दिखाओ।');
  assert.match(search.turn.text,/विकल्प/);
  const selected=await u.submit('पहला वाला ऑर्डर कर दो');
  assert(selected.review);
  assert.equal((await u.submit('दो प्लेट कर दो।')).review?.items[0]?.quantity,2);
  assert.equal((await u.submit('एक और')).cart.items[0]?.quantity,3);
  assert.equal((await u.submit('नहीं')).review,undefined);
  assert.equal(await u.count(),0);
  await u.submit({kind:'preview'});
  assert.equal((await u.submit('हाँ, ऑर्डर कर दो।')).turn.order?.status,'PLACED');
});
test('negative and compound instructions invalidate checkout without accidentally placing',async()=>{
  const u=await shopper();
  await u.submit({kind:'add',dish_id:'D0001',quantity:1});
  await u.submit({kind:'preview'});
  assert.equal((await u.submit('haan, lekin quantity do kar do')).review?.total,686);
  assert(!(await u.submit('Haan mat karna, abhi ruk jao')).review);
  await u.submit('Haan');
  assert.equal(await u.count(),0);
  await u.submit({kind:'preview'});
  assert.equal((await u.submit('Nahi, ye wala hata do')).cart.items.length,0);
  assert.match((await u.submit('dry fruits nahi')).turn.text,/nuts/i);
  assert.match((await u.submit('do')).turn.text,/dish/i);
});
test('independent second approval, Hindi and Hinglish',async()=>{
  const u=await shopper();
  await u.submit({kind:'add',dish_id:'D0001',quantity:6});
  await u.submit({kind:'preview'});
  assert.equal((await u.submit('हाँ')).review?.stage,'second');
  assert.equal(await u.count(),0);
  assert.equal((await u.submit('haan confirm karo')).turn.order?.total,2058);
  assert.equal(await u.count(),1);
});
test('E · restricted food receives alternatives without incompatible mutations',async()=>{
  const u=await shopper({diet:'jain',allergens:['peanut','shellfish']});
  const t=await u.submit('Bhai prawn curry order kar do');
  assert.equal(t.cart.items.length,0);
  assert.match(t.turn.text,/compatible/);
  assert(t.turn.choices?.every(c=>c.dish.jain_friendly&&!c.dish.allergens.includes('shellfish')));
});
test('I · previous order recall and current Jain request',async()=>{
  const u=await shopper();
  await complete(db,u.me.id,{D0001:1});
  assert.equal((await u.submit('मेरा पिछला ऑर्डर फिर से कर दो।')).review?.total,343);
  await u.submit('नहीं');
  await u.submit({kind:'remove',line_id:(await u.reload()).cart.items[0]!.line_id});
  await u.newChat();
  const t=await u.submit('Mera usual order kar do, lekin aaj Jain chahiye');
  assert(t.cart.items.every(i=>i.jain_friendly));
  assert.equal(await u.count(),1);
});

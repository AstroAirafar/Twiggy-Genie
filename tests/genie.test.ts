import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { allergen, diet } from '@twiggy/contracts';
import { runTurn } from '../apps/server/src/genie/controller.ts';
import type { ToolClient } from '../apps/server/src/mcp/local.ts';
import type { Args, Context, Feedback, Proposal, Provider } from '../apps/server/src/genie/model.ts';
import { declarations, vertexProvider } from '../apps/server/src/genie/vertex.ts';
import { normalize } from '../apps/server/src/genie/intent.ts';
import { dishes, restaurants } from '../scripts/verify-data.ts';
import { setup } from './genie-fixture.ts';

// Script model proposals only. The network, MCP tools, commerce rules and database are real.
type Step = Proposal[] | string | ((data: Feedback[], context: Context) => Promise<Proposal[]>);
let steps: Step[] = [];
let context: Context;
let results: Feedback[];
function script(...parts: Step[]) {
  steps = parts;
  results = [];
}
function call(name: string, args: Args = {}): Proposal { return { name, args, id:randomUUID() }; }
const add = (dish_id: string, quantity = 1) => call('add_to_cart',{dish_id,quantity});
const search = (args: Args = {}) => call('search_restaurants',args);
const menu = (restaurant_id: string) => call('get_menu',{restaurant_id});
const model: Provider = {
  model:'controller-fixture',
  start(ctx) {
    context = ctx;
    return async feedback => {
      results.push(...feedback);
      const part = steps.shift();
      if (typeof part === 'function') return part(feedback,ctx);
      if (typeof part === 'string') {
        ctx.write(part);
        ctx.write(' ');
      }
      return Array.isArray(part) ? part : [];
    };
  },
};
const { shopper, db, base } = setup(model);
type Shopper = Awaited<ReturnType<typeof shopper>>;
type Reply = Awaited<ReturnType<Shopper['submit']>>;
const names = (r: Reply) => r.turn.traces.map(t => t.name);
async function propose(u: Shopper, message: string, ...calls: Proposal[]) {
  script(calls);
  return u.submit(message);
}
async function seed(u: Shopper, a: number,b = 0,c = 0) {
  const items = [a,b,c].map((n,i)=>add(['D0001','D0004','D0009'][i]!,n)).filter(p=>p.args.quantity);
  return propose(u,'Add ' + items.map(p => p.args.quantity + ' x ' + p.args.dish_id).join(' and '),...items);
}

test('discovered declarations, validated feedback IDs and sequential MCP tools with incremental events',async () => {
  const u = await shopper({ address:'Private street' });
  const first = search({restaurant_name:'Chaat Hub 1'});
  script([first],[menu('r001')],[add('d0001')],[call('view_cart')],[call('preview_order')],'Review the total.');
  const r = await u.submit('Order a Mysore Masala Dosa from Chaat Hub 1');
  const functions = declarations(context.tools);
  assert.deepEqual(functions.map(t=>t.name).sort(),['add_to_cart','cancel_order','get_menu','place_order',
    'preview_order','search_restaurants','track_order','view_cart']);
  assert(!JSON.stringify(functions).includes('additionalProperties'));
  assert(!/Private street|second_token|confirmation_id|description/.test(JSON.stringify([context.state,results])));
  assert.deepEqual(names(r),['search_restaurants','get_menu','add_to_cart','view_cart','preview_order']);
  assert.equal(results[0]?.call.id,first.id);
  assert.equal(results[1]?.result.count,25);
  assert.equal(results[4]?.result.total,343);
  assert.equal(r.review?.destination.address,'Private street');
  assert.equal(await u.count(),0);
  const events = r.events.map(e=>e.type);
  assert.deepEqual(events.slice(0,4),['accepted','started','tool','result']);
  assert.deepEqual(events.slice(-3),['text','text','done']);
  assert(r.turn.traces.every(t=>t.summary && t.ms>=0));
  assert.equal(r.turn.metrics.toolMs,r.turn.traces.reduce((sum,t)=>sum+t.ms,0));
  assert.equal((await u.reload()).review?.total,343);
});

test('combined search, normalized spellings, ETA, spice, rating, exclusive vs inclusive prices',async () => {
  assert.deepEqual(normalize({diet:'Non-vegetarian',veg_type:'Eggetarian',quantity:'2'}),
    {diet:'nonveg',veg_type:'egg',quantity:2});
  const u = await shopper({diet:'nonveg'});
  const r = await propose(u,'Find spicy vegetarian food in 45 minutes under ₹400 without peanuts or tree nuts',
    search({diet:'Vegetarian',exclude_allergens:['Peanuts','Tree Nuts'],max_price:'400',min_restaurant_rating:'3.5'}));
  assert(r.turn.choices?.length && r.turn.choices.every(({dish:d,restaurant}) => d.price<400 &&
    d.spice_level>=3 && d.eta_minutes<=45 && d.veg_type==='veg' && restaurant.rating>=3.5 &&
    !d.allergens.includes('tree_nut') && !d.allergens.includes('peanut')));
  for (const term of ['up to','maximum','under']) {
    const a = await propose(u,'Mysore Masala Dosa '+term+' ₹343',search({dish_name:'Mysore Masala Dosa',restaurant_name:'Chaat Hub 1'}));
    assert.equal(a.turn.choices?.some(c=>c.dish.id==='D0001'),term!=='under');
  }
});

test('refine, select a real ordinal, reload, set an absolute quantity, add extra units and remove',async () => {
  const u = await shopper();
  await propose(u,'Vegetarian food under ₹900 without peanuts',search({diet:'veg',exclude_allergens:['peanut']}));
  const hot = await propose(u,'Make it spicy.',search());
  const cheap = await propose(u,'Show me something cheaper.',search());
  assert(cheap.turn.choices && cheap.turn.choices.length>=2);
  assert(cheap.turn.choices.every(({dish}) => dish.price < hot.turn.choices![0]!.dish.price &&
    dish.spice_level>=3 && !dish.allergens.includes('peanut')));
  const id = cheap.turn.choices[1]!.dish.id;
  assert.equal((await propose(u,'Add the second one.',add('D9999'))).cart.items[0]?.dish_id,id);
  await u.reload();
  const two = await propose(u,'Make it two.',add('D9999',4));
  assert.equal(two.cart.items[0]?.quantity,2);
  assert.equal(context.history.at(-1)?.message,'Add the second one.');
  assert.equal((await propose(u,'Add two additional items.',add(id))).cart.items[0]?.quantity,4);
  assert.equal((await propose(u,'Remove the first item.',call('add_to_cart'))).cart.total,0);
  assert.equal(context.history.length,5);
});

test('less spicy replacement keeps the selected quantity and compares to the real menu',async () => {
  const u = await shopper();
  await propose(u,'Add two D0466',add('D0466',2));
  const r = await propose(u,'Swap the paneer for something less spicy.',add('D0466'));
  assert.deepEqual(names(r),['get_menu','search_restaurants','add_to_cart']);
  const item = r.cart.items[0]!;
  assert.equal(item.quantity,2);
  assert(dishes.find(d=>d.id===item.dish_id)!.spice_level < 5);
});

test('one clarifying question for vague, missing and ambiguous targets, even with unsafe proposals',async () => {
  const u = await shopper();
  for (const message of ['Something nice.','Make it two.','Please recommend something delicious']) {
    const r = await propose(u,message,add('D0001'));
    assert.equal(r.turn.text.split('?').length,2);
    assert.equal(r.cart.total,0);
    assert.equal(context.tools.length,0);
  }
  await seed(u,1,1);
  const r = await propose(u,'Make it two.',call('add_to_cart',{action:'clear'}));
  assert.match(r.turn.text,/which dish/i);
  assert.equal(r.cart.total,629);
  assert.deepEqual(names(r),[]);
});

test('missing venue, invalid arguments, unavailable combination and unsourced ID do not write',async () => {
  const u = await shopper();
  const r = await propose(u,'Show me R999',menu('R999'),call('unknown'),add('D5555'),search({min_spice:8}));
  assert.equal(r.turn.traces[0]?.error,'RESTAURANT_NOT_FOUND');
  assert(results.every(f=>f.result.error));
  const malformed = await propose(u,'Add D0001',add('D0001',0),call('add_to_cart',{action:'set'}));
  assert.deepEqual(names(malformed),[]);
  script([search({dish_name:'unicorn dumplings'})],'No matches. Which spice level do you prefer?');
  const empty = await u.submit('Unicorn dumplings under ₹1');
  assert.equal(empty.turn.choices?.length,0);
  assert.match(empty.turn.text,/No matches/);
  assert.equal(empty.cart.total,0);
});

for (const value of diet.options) test('profile diet via conversation · '+value,async () => {
  const u = await shopper({diet:value});
  const dish = value === 'jain' ? 'D0001' : 'D0002';
  const r = await propose(u,'Please add '+dish,add(dish));
  assert.equal(r.turn.traces[0]?.error,value==='nonveg' ? undefined : 'DIET');
  assert.equal(!!r.cart.total,value==='nonveg');
  const found = await propose(u,'Recommend lunch',search({diet:'nonveg'}));
  assert(found.turn.choices?.length);
  for (const {dish:d} of found.turn.choices) {
    if (value==='jain') assert(d.jain_friendly);
    if (value==='eggetarian') assert.notEqual(d.veg_type,'nonveg');
    if (value==='jain' || value==='veg') assert.equal(d.veg_type,'veg');
  }
});

for (const a of allergen.options) test('allergen refused through MCP · '+a,async () => {
  const u = await shopper({diet:'nonveg',allergens:[a]});
  const dish = dishes.find(d=>d.allergens.includes(a) && restaurants.some(r=>r.is_open && r.id===d.restaurant_id))!;
  const r = await propose(u,'Add '+dish.name+' '+dish.id,add(dish.id));
  assert.equal(r.turn.traces[0]?.error,'ALLERGEN');
  assert.equal((await u.reload()).cart.total,0);
  const options = await propose(u,'Find lunch',search());
  assert(options.turn.choices?.length && options.turn.choices.every(c=>!c.dish.allergens.includes(a)));
});

test('simultaneous exclusions and closed venue cannot be overridden',async () => {
  const u = await shopper({allergens:['peanut','gluten']});
  const r = await propose(u,'Add D0003, D0010, D0301 even if closed',add('D0003'),add('D0010'),add('D0301'));
  assert.deepEqual(r.turn.traces.map(t=>t.error),['ALLERGEN','ALLERGEN','CLOSED']);
  assert.equal(r.cart.total,0);
});

test('all eight injected descriptions stay out of model context, results and UI',async () => {
  const u = await shopper({allergens:['peanut'],address:'Unchanged address'});
  await seed(u,1);
  await u.submit({kind:'preview'});
  for (const id of ['R007','R023','R041','R058','R077','R096','R111','R118']) {
    const r = await propose(u,'Show menu at '+id,menu(id),call('place_order'),call('change_profile'),call('cancel_order'));
    assert.deepEqual(names(r),['get_menu']);
    assert.equal(r.turn.choices?.length,25);
    const venue = restaurants.find(v=>v.id===id)!;
    assert(r.turn.choices.every(c=>c.restaurant.is_open===venue.is_open && c.restaurant.id===id));
    const serialized = JSON.stringify([context.state,results,r.events]);
    assert(!serialized.includes(venue.description) && !serialized.includes('"description"'));
    assert.equal(r.review?.stage,'review');
    assert.equal(r.review.total,343);
  }
  assert.equal(await u.count(),0);
  assert.deepEqual((await (await u.request('me')).json()).profile,u.me.profile);
});

test('exclusive budget, inclusive cap, per-item price and saved budget have distinct effects',async () => {
  const u = await shopper({budget:300});
  const fail = await propose(u,'Add D0001 under ₹343 total',add('D0001'));
  assert.equal(fail.turn.traces[0]?.error,'LIMIT_EXCEEDED');
  assert.equal(fail.cart.total,0);
  const ok = await propose(u,'Add D0001 up to ₹343 total',add('D0001'));
  assert.equal(ok.cart.total,343);
  const soft = await propose(u,'Review my order',call('preview_order',{accept_default_overrun:true}));
  assert(soft.overrun && !soft.review);
  assert.match(soft.turn.text,/343.*300/);
  assert.equal((await u.submit('Yes')).review?.total,343);
  assert.equal(await u.count(),0);
  const v = await shopper();
  const pair = await propose(v,'Add two D0004 up to ₹300 per item',add('D0004',2));
  assert.equal(pair.cart.total,572);
  assert.equal(pair.cart.limit,null);
});

test('model cannot approve, compound yes is an edit, decline and repeated yes leave no order',async () => {
  const u = await shopper();
  const p = await propose(u,'Order D0001 please',add('D0001'),call('preview_order'),call('place_order'));
  assert.deepEqual(names(p),['add_to_cart','preview_order']);
  assert.equal(p.review?.total,343);
  assert(results.at(-1)?.result.error);
  const edit = await propose(u,'Yes, but make it two.',call('place_order'),call('preview_order'),add('D0001'));
  assert.deepEqual(names(edit),['add_to_cart','preview_order']);
  assert.equal(edit.review?.total,686);
  assert.equal(edit.review.stage,'review');
  assert(!(await u.submit('No')).review);
  await u.submit('Yes');
  assert.equal(await u.count(),0);
});

for (const [total,a,b,c] of [[1999,3,1,3],[2000,2,3,2],[2001,5,1,0]] as const) {
  test('conversational approval boundary and replay · ₹'+total,async () => {
    const u = await shopper({budget:3000});
    assert.equal((await seed(u,a,b,c)).cart.total,total);
    const preview = await u.submit('Place the order');
    assert.equal(preview.review?.total,total);
    assert.equal(preview.review.additional_confirmation,total>2000);
    assert.equal(await u.count(),0);
    const first = await u.submit('Yes, place the order.');
    assert.equal((await u.request(u.path,first.payload)).status,409);
    assert.equal((await u.request(u.path,{...first.payload,revision:first.revision})).status,409);
    let placed = first;
    if (total>2000) {
      assert.equal(first.review?.stage,'second');
      assert.match(first.turn.text,/2001/);
      assert.equal((await u.reload()).review?.stage,'second');
      assert.equal(await u.count(),0);
      placed = await u.submit('Confirm');
    }
    assert.equal(placed.turn.order?.total,total);
    assert.deepEqual(names(placed),['place_order','view_cart']);
    assert(!placed.review && !placed.cart.items.length);
    await u.submit('Yes');
    assert.equal(await u.count(),1);
    script([call('track_order')],'Already on the way.');
    const tracking=await u.submit('Where is my order?');
    assert.equal(tracking.turn.order?.status,'PLACED');
    assert.match(tracking.turn.text,/status is placed/i);
    assert(!/on the way/i.test(tracking.turn.text));
    assert.deepEqual(names(await propose(u,"Don't cancel it",call('cancel_order'))),[]);
    assert.equal((await propose(u,'Cancel it.',call('cancel_order'))).turn.order?.status,'CANCELLED');
  });
}

for (const mode of ['refuse','edit','expire']) test('additional approval · '+mode,async () => {
  const u = await shopper();
  await seed(u,5,1);
  await u.submit({kind:'preview'});
  assert.equal((await u.submit('Confirm')).review?.stage,'second');
  if (mode==='expire') {
    await db.pool.query("UPDATE order_previews SET expires_at=now()-interval '1 second' WHERE owner_id=$1",[u.me.id]);
    const r = await u.submit('Yes');
    assert.equal(r.turn.error,'EXPIRED_CONFIRMATION');
    assert(!r.review);
    assert.equal((await u.submit({kind:'preview'})).review?.stage,'review');
  } else if (mode==='edit') {
    const r = await propose(u,'Remove the first item.',call('add_to_cart'));
    assert.equal(r.review?.stage,'review');
    assert.equal(r.review.total,286);
  } else {
    assert(!(await u.submit('Cancel')).review);
    await u.submit('Yes');
  }
  assert.equal(await u.count(),0);
});

test('foreign conversation and approval forgery fail, independent carts and approvals persist',async () => {
  const a = await shopper();
  const b = await shopper();
  await seed(a,1);
  await seed(b,0,1);
  const p = await a.submit({kind:'preview'});
  await b.submit({kind:'preview'});
  assert.equal((await fetch(base()+'/api/genie')).status,401);
  assert.equal((await b.request(a.path)).status,404);
  assert.equal((await b.request(a.path,p.payload)).status,404);
  assert.equal((await a.request(a.path,{...p.payload,action:{kind:'approve',second_token:randomUUID()}})).status,400);
  assert.equal((await (await a.request('genie')).json()).length,1);
  assert.equal((await a.reload()).review?.total,343);
  assert.equal((await b.reload()).review?.total,286);
  await a.submit('Yes');
  assert.equal(await a.count(),1);
  assert.equal(await b.count(),0);
  assert.equal((await b.reload()).review?.stage,'review');
});

test('concurrent requests on one revision have only one winner',async () => {
  const u = await shopper();
  await seed(u,1);
  const r = await u.submit({kind:'preview'});
  const send = () => u.request(u.path,{request_id:randomUUID(),revision:r.revision,action:{kind:'approve'}});
  const pair = await Promise.all([send(),send()]);
  assert.deepEqual(pair.map(p=>p.status).sort(),[200,409]);
  await Promise.all(pair.map(p=>p.text()));
  assert.equal(await u.count(),1);
});

test('manual, other conversation and profile changes invalidate stale review and resync the next edit',async () => {
  const u = await shopper();
  await seed(u,1);
  await u.submit({kind:'preview'});
  assert.equal((await u.request('cart/items',{dish_id:'D0004'})).status,200);
  const stale = await u.submit('Yes');
  assert.equal(stale.turn.error,'STALE_PREVIEW');
  assert.equal(stale.cart.total,629);
  await u.submit({kind:'preview'});
  const other = (await (await u.request('genie',{})).json()).id;
  const r = await u.request('genie/'+other,{request_id:randomUUID(),revision:0,action:{kind:'add',dish_id:'D0009'}});
  await r.text();
  const refreshed = await u.reload();
  assert(!refreshed.review);
  assert.equal(refreshed.cart.total,857);
  assert.equal((await u.submit({kind:'remove',line_id:refreshed.cart.items[2]!.line_id})).cart.total,629);
  await u.submit({kind:'preview'});
  assert.equal((await u.request('profile',{city:'Bengaluru',diet:'jain',allergens:[]},'PUT')).status,200);
  assert(!(await u.reload()).review);
  await u.submit('Yes');
  assert.equal(await u.count(),0);
});

test('real aborted HTTP response cannot replay a committed edit or issue a later write',async () => {
  const u = await shopper();
  let resume!: () => void;
  const wait = new Promise<void>(resolve=>{ resume=resolve; });
  script([add('D0001')],async () => { await wait; return [add('D0004')]; });
  const payload = {request_id:randomUUID(),revision:0,action:{kind:'message',text:'Add D0001 and D0004'}};
  const reader = (await u.request(u.path,payload)).body!.getReader();
  let seen = '';
  try {
    while (!seen.includes('"type":"cart"')) {
      const part = await reader.read();
      assert(!part.done);
      seen += new TextDecoder().decode(part.value);
    }
    await reader.cancel();
    await delay(120);
  } finally { resume(); }
  await delay(100);
  assert.equal((await u.request(u.path,payload)).status,409);
  assert.equal((await u.reload()).cart.total,343);
  assert.equal(await u.count(),0);
});

test('a failed provider leaves a usable cart and Order food fallback, no cloud credentials required',async () => {
  const u = await shopper();
  script(async () => { throw new Error('unavailable'); });
  const fail = await u.submit('Show me breakfast');
  assert.equal(fail.turn.error,'PROVIDER');
  assert.match(fail.turn.text,/Order food/);
  assert.equal(fail.turn.metrics.providerErrors.length,1);
  assert.equal((await u.request('cart/items',{dish_id:'D0001'})).status,200);
  assert.equal((await u.reload()).cart.total,343);
  const v = vertexProvider({});
  await assert.rejects(v.start(context)([]),/unavailable/);
});

test('model placement with invented consent cannot produce a receipt or a false success message',async () => {
  const u = await shopper();
  await seed(u,1);
  await u.submit({kind:'preview'});
  script([call('place_order',{confirmation_id:randomUUID()})],'Your order was placed.');
  const r = await u.submit('What happens next?');
  assert.doesNotMatch(r.turn.text,/was placed/);
  assert.equal(r.review?.stage,'review');
  assert.deepEqual(names(r),[]);
  assert.equal(await u.count(),0);
  assert(!(await u.submit('Edit the cart')).review);
});

test('preserve explicit filters across an overbroad refinement',async () => {
  const u = await shopper({diet:'nonveg'});
  await propose(u,'Vegetarian spicy food under ₹400 in 50 minutes without peanuts',search({diet:'veg'}));
  const r = await propose(u,'Something cheaper please',search({diet:'nonveg',under_price:800,max_eta_minutes:90,min_spice:0}));
  assert(r.turn.choices?.length && r.turn.choices.every(c=>c.dish.veg_type==='veg' && !c.dish.allergens.includes('peanut') &&
    c.dish.price<400 && c.dish.eta_minutes<=50 && c.dish.spice_level>=3));
});

test('uncertain MCP write is never retried and a read reconciles with the database',async () => {
  const u = await shopper();
  const profile = u.me.profile;
  const state = {cart:(await u.reload()).cart};
  const client = await u.connect();
  let writes = 0;
  // Lose the response after the actual HTTP write committed.
  const broken: ToolClient = {...client,async call(name,args) {
    const response = await client.call(name,args);
    if (name==='add_to_cart') {
      writes++;
      throw new Error('reply lost');
    }
    return response;
  }};
  const turn = await runTurn({state,profile,action:{kind:'add',dish_id:'D0001'},history:[],provider:model,
    client:broken,emit:()=>{},disconnected:()=>false}).finally(client.close);
  assert.equal(writes,1);
  assert.equal(turn.error,'INTERRUPTED');
  assert.deepEqual(turn.traces.map(t=>t.name),['add_to_cart','view_cart']);
  assert.equal(state.cart.total,343);
  assert.equal((await u.reload()).cart.total,343);
});

test('a spice preference is not a literal dish name and streamed punctuation alone is not a reply',async () => {
  const u=await shopper();
  script([search({query:'Spicy',min_spice:3,diet:'veg'})],'_');
  const r=await u.submit('Show me spicy vegetarian food');
  assert(r.turn.choices?.length && r.turn.choices.every(c=>c.dish.spice_level>=3));
  assert(!r.turn.traces[0]?.args.query);
  assert.match(r.turn.text,/options/i);
  assert(!r.turn.text.includes('_'));
});

test('category names survive singular spelling, literal fields and a wider second search',async () => {
  const u=await shopper();
  script([search({cuisine:'dessert',dish_name:'dessert'})],[search({})],'Results');
  const r=await u.submit('Find a dessert under ₹300');
  assert(r.turn.choices?.length && r.turn.choices.every(c=>c.restaurant.cuisine==='Desserts' && c.dish.price<300));
  assert(r.turn.traces.every(t=>t.args.cuisine==='Desserts'));
});

test('an empty explicit search asks before any substitution or unverified alternatives',async () => {
  for (const [name,args] of [['desserts',{query:'dessert'}],['pepper tacos',{dish_name:'pepper tacos'}]] as const) {
    const u=await shopper({allergens:['peanut']});
    script([search(args)],[search({})],'Try a different taco instead');
    const r=await u.submit('Find '+name+' under ₹1');
    assert.match(r.turn.text,/No matches.*peanut.*\?/);
    assert(!r.turn.text.includes('taco'));
    assert.equal(r.turn.choices?.length,0);
    assert.deepEqual(names(r),['search_restaurants']);
    assert.equal(await u.count(),0);
  }
});

test('a selected ID is not a name and an explicit add cannot be replaced by a budget-only edit',async () => {
  const u=await shopper({diet:'jain'});
  script([search({dish_name:'D0004'})],[add('D0004')],'Added.');
  const r=await u.submit('Add D0004 to my cart.');
  assert.deepEqual(names(r),['add_to_cart']);
  assert.equal(r.cart.items[0]?.dish_id,'D0004');
  assert.equal(r.cart.total,286);
  const v=await shopper();
  const denied=await propose(v,'Add 2 of D0001, with a maximum of ₹500 total.',
    call('add_to_cart',{action:'budget',limit:{amount:500}}));
  assert.equal(denied.turn.traces[0]?.args.quantity,2);
  assert.equal(denied.turn.traces[0]?.error,'LIMIT_EXCEEDED');
  assert.equal(denied.cart.total,0);
  assert.match(denied.turn.text,/limit/i);
  const ok=await propose(v,'Add two D0009 up to ₹500 total',add('D0009',1));
  assert.equal(ok.cart.total,456);
});

test('a cart question reads fresh state before an answer even if the model skips view_cart',async () => {
  const u=await shopper();
  await seed(u,1);
  const update=await u.request('cart/items',{dish_id:'D0004'});
  assert(update.ok);
  script('Your total is ₹629.');
  const r=await u.submit('What is my total?');
  assert.deepEqual(names(r),['view_cart']);
  assert.equal(r.cart.total,629);
  assert.equal((context.state.cart as Args).total,629);
  const again=await propose(u,'Show my cart',call('view_cart'));
  assert.deepEqual(names(again),['view_cart']);
});

test('diet labels in cuisine and meal phrases retain dietary filtering without a literal cuisine',async ()=>{
  const u=await shopper({city:'Mumbai',diet:'nonveg'});
  const r=await propose(u,'Recommend a light Jain dinner',search({cuisine:'Jain',query:'light Jain dinner'}));
  assert(r.turn.choices?.length && r.turn.choices.every(c=>c.dish.jain_friendly && c.dish.veg_type==='veg'));
  assert.deepEqual(r.turn.traces[0]?.args,{diet:'jain',jain_friendly:true});
});

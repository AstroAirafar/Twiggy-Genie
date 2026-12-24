import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {setup} from './genie-fixture.ts';
import {offline,update,type Shopper} from './phase7-fixture.ts';
import {groupDetails,type Group} from '@twiggy/contracts/groups';
import {delivered} from '../apps/server/src/commerce/preferences.ts';
import {advanceOrders} from '../apps/server/src/commerce/simulator.ts';

const {db,shopper,base}=setup(offline);
async function get(user:Shopper,path:string,body?:unknown,status=200) {
  const r=await user.request('groups'+path,body);
  assert.equal(r.status,status,path);
  const json=await r.json();
  if(status===200 && !Array.isArray(json) && !json.left) return groupDetails.parse(json);
  return json as Group;
}
const create=(u:Shopper,limit?:number)=>get(u,'',{name:'Lunch',nickname:'Host',limit});
const join=(u:Shopper,g:Group,status=200)=>get(u,'/join',{nickname:'Guest',invite:g.invite},status);
const act=(u:Shopper,g:Group,action:string,extra={},status=200)=>get(u,'/'+g.id,{action,...extra},status);
const set=(u:Shopper,g:Group,dish_id:string,quantity=1,status=200)=>act(u,g,'set',
  {dish_id,quantity,version:g.members.find(m=>m.mine)!.version},status);
async function preview(u:Shopper,g:Group) {
  const closed=await act(u,g,'close',{version:g.version});
  return act(u,g,'preview',{cart_version:closed.version,accept_default_overrun:true});
}
function approval(g:Group) {
  const {confirmation_id,second_token}=g.review!;
  return {confirmation_id,second_token};
}

test('private groups, expiring and rotated invitations, idempotent join, leave and cancellation',async()=>{
  const [a,b,c]=await Promise.all([shopper({address:'Private test destination'}),shopper(),shopper()]);
  const g=await create(a);
  assert.equal((await fetch(base()+'/api/groups/'+g.id)).status,401);
  for(const suffix of ['','/stream','/menu'])assert.equal((await b.request('groups/'+g.id+suffix)).status,404);
  await join(b,{...g,invite:randomBytes(32).toString('base64url')},404);
  await db.pool.query("UPDATE meal_groups SET invite_until=now()-interval '1 second' WHERE id=$1",[g.id]);
  await join(b,g,404);
  const fresh=await act(a,g,'rotate');
  const other=await create(c);
  const member=await join(b,fresh);
  assert(!member.owner&&!member.address&&!member.invite&&!JSON.stringify(member).includes('Private test destination'));
  assert.equal((await join(b,fresh)).members.length,2);
  await get(b,'/'+other.id,undefined,404);
  await act(a,g,'revoke');
  await join(c,fresh,404);
  await set(b,member,'D0001');
  await act(b,g,'leave');
  assert.equal((await get(a,'/'+g.id)).total,0);
  await get(b,'/'+g.id,undefined,404);
  await act(a,g,'cancel');
  await set(a,g,'D0001',1,409);
});

test('parallel shoppers, independent groups, same dish, stale retries, foreign edits and personal carts',async()=>{
  const [a,b,c,d]=await Promise.all([shopper(),shopper(),shopper(),shopper()]);
  await a.request('cart/items',{dish_id:'D0004'});
  const [g,h]=await Promise.all([create(a),create(c)]);
  const [guest,peer]=await Promise.all([join(b,g),join(d,h)]);
  const start=performance.now();
  const [aa,bb]=await Promise.all([set(a,g,'D0001'),set(b,guest,'D0001',2),set(c,h,'D0004'),set(d,peer,'D0009')]);
  await Promise.all([set(a,aa,'D0001',3),set(b,bb,'D0001',4)]);
  const current=await get(a,'/'+g.id);
  console.log('Concurrent group edits ms',Math.round(performance.now()-start));
  assert.equal(current.total,343*7);
  assert.equal(current.members.length,2);
  assert.equal((await get(c,'/'+h.id)).total,514);
  await set(b,guest,'D0001',2,409);
  await act(b,bb,'set',{dish_id:'D0001',quantity:2,actor:a.me.id,version:2},400);
  const mine=await get(b,'/'+g.id);
  assert.equal((await set(b,mine,'D0001',0)).total,1029);
  assert.equal((await (await a.request('cart')).json()).total,286);
  await act(b,mine,'close',{version:mine.version},403);
});
test('current diet, allergies, budget, changing profile, availability, price and stale approval',async()=>{
  const [a,b]=await Promise.all([shopper({budget:250}),shopper({diet:'jain',allergens:['peanut']})]);
  const g=await create(a,700);
  const guest=await join(b,g);
  await set(a,g,'D0002',1,409);
  await set(b,guest,'D0001',1,409);
  await set(b,guest,'D0010',1,409);
  await set(b,guest,'D0004',3,409);
  const added=await set(b,guest,'D0004');
  const closed=await act(a,g,'close',{version:added.version});
  await act(a,g,'preview',{cart_version:closed.version},409);
  const p=await act(a,g,'preview',{cart_version:closed.version,accept_default_overrun:true});
  await act(b,g,'approve',approval(p),403);
  assert.equal((await a.request('orders/place',approval(p))).status,404);
  await set(b,added,'D0004',2,409);
  await join(b,g,404);
  await update(b,{allergens:['gluten']});
  await act(a,g,'approve',approval(p),409);
  await update(b,{allergens:[]});
  await db.pool.query("UPDATE restaurants SET is_open=false WHERE id='R001'");
  await act(a,g,'approve',approval(p),409);
  await db.pool.query("UPDATE restaurants SET is_open=true WHERE id='R001'");
  await db.pool.query("UPDATE dishes SET price=price+1 WHERE id='D0004'");
  await act(a,g,'approve',approval(p),409);
  assert.equal((await get(a,'/'+g.id)).total,287);
  await db.pool.query("UPDATE dishes SET price=price-1 WHERE id='D0004'");
  const opened=await act(a,g,'open');
  await act(a,g,'close',{version:opened.version});
  await act(a,g,'approve',approval(p),409);
  assert.equal(await a.count(),0);
});

for(const [total,x,y,z] of [[1999,3,1,3],[2000,2,3,2],[2001,5,1,0]] as const) {
  test('exactly one placement with concurrent approvals at '+total, async()=>{
    const [a,b]=await Promise.all([shopper(),shopper()]);
    const g=await create(a);
    const guest=await join(b,g);
    let latest=await set(a,g,'D0001',x);
    if(z)latest=await set(a,latest,'D0009',z);
    latest=await set(b,guest,'D0004',y);
    let p=await preview(a,latest);
    assert.equal(p.review?.total,total);
    if(total>2000){
      const first=approval(p);
      p=await act(a,g,'approve',first);
      assert(p.review?.second_token);
      await act(a,g,'approve',first);
      await act(a,g,'approve',{...first,second_token:randomUUID()},409);
      assert.equal(await a.count(),0);
    }
    const responses=await Promise.all([1,2].map(()=>a.request('groups/'+g.id,{action:'approve',...approval(p)})));
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
    assert.equal(await a.count(),1);
    assert.equal(await b.count(),0);
    const placed=await get(b,'/'+g.id);
    assert.equal(placed.delivery?.status,'PLACED');
    assert(!placed.review&&!placed.address);
    await join(b,g,404);
    await get(b,'/'+g.id+'/cancel-order',{},403);
    await get(a,'/'+g.id+'/cancel-order',{});
    assert.equal((await get(b,'/'+g.id)).delivery?.status,'CANCELLED');
  });
}
test('mixed diets, receipt and delivered preference memory keep per-member attribution',async()=>{
  const a=await shopper(),b=await shopper({diet:'nonveg'});
  const g=await create(a),guest=await join(b,g);
  await set(a,g,'D0001');
  const last=await set(b,await set(b,guest,'D0002'),'D0001',2);
  const p=await preview(a,last);
  const result=await act(a,g,'approve',approval(p));
  assert.equal(result.total,343*3+286);
  await advanceOrders(db,new Date(Date.now()+300000));
  const final=await get(b,'/'+g.id);
  assert.equal(final.delivery?.status,'DELIVERED');
  assert.equal(final.delivery?.events.length,5);
  const meals=async(u:Shopper)=>(await delivered(db.pool,u.me.id))[0]!.items.map(i=>i.dish_id+'x'+i.quantity).sort();
  assert.deepEqual(await meals(a),['D0001x1']);
  assert.deepEqual(await meals(b),['D0001x2','D0002x1']);
});

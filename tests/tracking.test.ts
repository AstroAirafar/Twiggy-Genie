import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import { delivered, rank } from '../apps/server/src/commerce/preferences.ts';
import { advanceOrders, recordEvent, startSimulator } from '../apps/server/src/commerce/simulator.ts';
import { trackOrder, cancelOrder } from '../apps/server/src/commerce/orders.ts';
import { combine, currentOrder } from '../apps/web/src/tracking.ts';
import { setup } from './genie-fixture.ts';
import { buy, lifecycle, observe, offline } from './phase7-fixture.ts';

const {db, shopper, base} = setup(offline);
const future = () => new Date(Date.now()+300000);
const stats = (values:number[]) => {
  const sorted = values.sort((a,b) => a-b);
  return {n:values.length,median:sorted[Math.floor(sorted.length/2)]!,max:sorted.at(-1)};
};

test('stream rejects anonymous, malformed and foreign credentials or orders',async () => {
  const a = await shopper(), b = await shopper();
  const order = await buy(db,a.me.id,{D0001:1});
  const url = base()+'/api/orders/stream';
  assert.equal((await fetch(url)).status,401);
  assert.equal((await fetch(url,{headers:{authorization:'Bearer invalid'}})).status,401);
  assert.equal((await b.stream(undefined,order.order_id)).status,404);
  assert.equal((await a.stream(undefined,'invalid')).status,400);
  const stream = await observe(await a.stream(undefined,order.order_id));
  try {
    const [event] = await stream.next();
    assert.equal(event?.order_id,order.order_id);
    assert.equal(event?.occurred_at,order.placed_at);
    assert.equal(event?.status,'PLACED');
  } finally { await stream.close(); }
});

test('automatic five-stage push matches durable times, no chat turns or model calls',async t => {
  const u = await shopper();
  const s = await observe(await u.stream());
  t.after(s.close);
  assert.deepEqual(await s.next(),[]);
  const received = [];
  const stop = startSimulator(db,170);
  t.after(stop);
  const order = await buy(db,u.me.id,{D0001:1},170);
  while (received.length < 5) received.push(...await s.next());
  assert.deepEqual(received.map(e => e.status),lifecycle);
  assert.equal(new Set(received.map(e=>e.id)).size,5);
  await advanceOrders(db,future());
  const final = await trackOrder(db.pool,u.me.id,order.order_id);
  assert.deepEqual(received,final.events.map(e=>({...e,order_id:order.order_id})));
  assert.equal((await u.reload()).revision,0);
  const manual = await u.submit({kind:'track',order_id:order.order_id});
  assert.deepEqual(manual.turn.order,final);
  assert.equal(manual.turn.metrics.modelCalls,0);
  assert.deepEqual(manual.turn.traces.map(t=>t.name),['track_order']);
  console.log('Pushed timeline',JSON.stringify(received.map(({status,occurred_at})=>({status,occurred_at}))));
});

test('a rollback cannot publish, cancellation terminates, concurrent advances are unique',async t => {
  const u = await shopper();
  const one = await buy(db,u.me.id,{D0001:1});
  const two = await buy(db,u.me.id,{D0004:1});
  const s = await observe(await u.stream());
  t.after(s.close);
  assert.equal((await s.next()).length,2);
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await recordEvent(client,one.order_id,'ACCEPTED',new Date());
  } finally { await client.query('ROLLBACK'); client.release(); }
  await cancelOrder(db,u.me.id,one.order_id);
  const events = await s.next();
  assert.deepEqual(events.map(e => e.status),['CANCELLED']);
  await Promise.all([advanceOrders(db,future()),advanceOrders(db,future())]);
  const updates = await s.next();
  assert(updates.every(e=>e.order_id === two.order_id));
  assert.deepEqual(updates.map(e=>e.status),lifecycle.slice(1));
  assert.equal((await trackOrder(db.pool,u.me.id,one.order_id)).events.length,2);
  assert.equal((await delivered(db.pool,u.me.id)).length,1);
});

test('resume after several missed transitions, duplicate and delayed frames cannot roll back', async () => {
  const u = await shopper();
  const order = await buy(db,u.me.id,{D0001:1});
  const s = await observe(await u.stream());
  const initial = await s.next();
  await s.close();
  await advanceOrders(db,future());
  const start = performance.now();
  const reconnect = await observe(await u.stream(initial[0]!.id));
  try {
    assert.deepEqual(await reconnect.next(),initial);
    const missed = await reconnect.next();
    console.log('Resume ms',performance.now()-start);
    assert.deepEqual(missed.map(e=>e.status),lifecycle.slice(1));
    const live = combine(combine({},missed),[...initial,...missed.reverse()]);
    const receipt = currentOrder(order,live);
    assert.equal(receipt.status,'DELIVERED');
    assert.deepEqual(receipt.events.map(e=>e.status),lifecycle);
  } finally { await reconnect.close(); }
});

test('revoked bearer closes before the next private update',async () => {
  const u = await shopper();
  const s = await observe(await u.stream());
  await s.next();
  await db.pool.query('DELETE FROM bearer_tokens WHERE owner_id=$1',[u.me.id]);
  await buy(db,u.me.id,{D0001:1});
  await assert.rejects(s.next(),/Stream ended/);
  assert.equal((await u.stream()).status,401);
});

test('concurrent shoppers, two tabs each, bounded listener and cleanup under churn',async () => {
  const users = await Promise.all(Array.from({length:4},()=>shopper()));
  const streams = await Promise.all(users.flatMap(u=>[u,u].map(async u=>observe(await u.stream()))));
  const samples:number[] = [];
  const lookup:number[] = [];
  try {
    await Promise.all(streams.map(s=>s.next()));
    const orders = await Promise.all(users.map(u=>buy(db,u.me.id,{D0001:1})));
    const start = performance.now();
    await Promise.all(streams.map(async (s,i) => {
      const events = await s.next();
      assert.equal(events.length,1);
      assert.equal(events[0]!.order_id,orders[Math.floor(i/2)]!.order_id);
    }));
    console.log('Eight streams, placement reads after all writes ms',performance.now()-start);
    const turns = Promise.all(users.map(u=>u.submit('What do I usually eat?')));
    for (let i=1;i<=4;i++) {
      const before = performance.now();
      await advanceOrders(db,new Date(Math.max(...orders.map(o=>Date.parse(o.placed_at)))+60000*i));
      await Promise.all(streams.map(async (s,index) => {
        const events = await s.next();
        samples.push(performance.now()-before);
        assert.equal(events[0]!.order_id,orders[Math.floor(index/2)]!.order_id);
        assert.deepEqual(events.map(e=>e.status),[lifecycle[i]]);
      }));
    }
    await turns;
    for (let i=0;i<20;i++) {
      const before = performance.now();
      assert.equal(rank(await delivered(db.pool,users[i%4]!.me.id)).length,1);
      lookup.push(performance.now()-before);
    }
    console.log('Performance ms',JSON.stringify({advanceThroughRead:stats(samples),oneOrderPreference:stats(lookup),
      connections:db.pool.totalCount,busy:db.pool.totalCount-db.pool.idleCount}));
    assert(db.pool.totalCount <= db.pool.options.max!);
  } finally { await Promise.all(streams.map(s=>s.close())); }
  for (let i=0;i<10;i++) {
    const s = await observe(await users[0]!.stream());
    await s.next();
    await s.close();
  }
  for (let i=0;i<80 && db.pool.totalCount!==db.pool.idleCount;i++) await wait(25);
  assert.equal(db.pool.totalCount,db.pool.idleCount);
  assert.equal(db.pool.waitingCount,0);
});

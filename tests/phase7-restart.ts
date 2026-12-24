import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { openDatabase } from '@twiggy/db';
import type { Thread } from '@twiggy/contracts/genie';
import { createApplication } from '../apps/server/src/application.ts';
import { readConfig } from '../apps/server/src/config.ts';
import { startSimulator } from '../apps/server/src/commerce/simulator.ts';
import { resourceRoot } from '../scripts/resources.ts';
import { testDatabase } from './database.ts';
import { buy, complete, lifecycle, observe, offline } from './phase7-fixture.ts';

const config = readConfig(process.env);
if (!isMainThread) {
  const db = openDatabase(workerData.url);
  const server = createApplication(db,{...config,NODE_ENV:'test'},undefined,offline).listen(0,'127.0.0.1');
  await once(server,'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  startSimulator(db,250);
  parentPort!.postMessage('http://127.0.0.1:'+address.port+'/api/');
} else test('disposable order and recall survive app and managed database restarts',async t => {
  const fixture = testDatabase(config.DATABASE_URL);
  const { db } = fixture;
  const local = join(resourceRoot,'Local');
  assert.equal(new URL(config.DATABASE_URL).hostname,'127.0.0.1');
  let app: Worker | undefined;
  let base:string;
  t.after(async () => {
    await app?.terminate();
    await fixture.dispose();
  });
  await fixture.prepare();
  const cluster = (await db.pool.query('SHOW data_directory')).rows[0];
  assert.equal(realpathSync(cluster.data_directory),realpathSync(join(local,'postgres/pgdata')));
  async function launch() {
    app = new Worker(import.meta.filename,{workerData:{url:fixture.url}});
    [base] = await once(app,'message');
  }
  await launch();
  let bearer = '';
  async function request(path:string,body?:unknown,cursor?:string) {
    const res = await fetch(base+path,{method:body ? 'POST' : 'GET',body:JSON.stringify(body),
      headers:{'content-type':'application/json',...(bearer ? {authorization:bearer} : {}),...(cursor ? {'Last-Event-ID':cursor} : {})},
      signal:AbortSignal.timeout(20000)});
    assert.equal(res.status,200);
    return res;
  }
  const token = (await (await request('eval/token',{city:'Bengaluru',diet:'veg',allergens:[]})).json()).token;
  bearer = 'Bearer '+token;
  const id = (await (await request('me')).json()).id;
  await complete(db,id,{D0001:1});
  const track = await buy(db,id,{D0001:1},1400);
  const path = 'orders/stream?order_id='+track.order_id;
  const first = await observe(await request(path));
  const events = await first.next();
  assert.equal(events[0]?.status,'PLACED');
  await first.close();
  await app!.terminate();
  await delay(1550);
  await launch();
  const resumed = await observe(await request(path,undefined,events[0]!.id));
  assert.deepEqual(await resumed.next(),events);
  events.push(...await resumed.next());
  assert.equal(events[1]?.status,'ACCEPTED');
  async function reorder() {
    const thread = 'genie/'+(await (await request('genie',{})).json()).id;
    await request(thread).then(r=>r.json());
    const res = await request(thread,{revision:0,request_id:randomUUID(),action:{kind:'message',text:'Order my usual.'}});
    const result:Thread = JSON.parse((await res.text()).trim().split('\n').at(-1)!).thread;
    assert.equal(result.review?.total,343);
    assert.equal(result.cart.items[0]?.dish_id,'D0001');
    assert.equal(result.turns[0]?.metrics.modelCalls,0);
  }
  await reorder();
  const pending = await buy(db,id,{D0001:1},1000);
  const active = await observe(await request('orders/stream?order_id='+pending.order_id));
  const [placed] = await active.next();
  assert.equal(placed?.status,'PLACED');
  // Avoid keeping captured pipes open in the background PostgreSQL process.
  async function manage(action:'start'|'stop') {
    const child = spawn('powershell.exe',['-NoProfile','-File',join(local,'postgres.ps1'),action],
      {windowsHide:true,stdio:'ignore'});
    const [code] = await once(child,'exit');
    assert.equal(code,0);
  }
  console.log('Stopping the managed cluster during delivery');
  try { await manage('stop'); }
  finally { await manage('start'); }
  console.log('Cluster ready, verifying cursor replay');
  // Any frames committed during shutdown must agree with the replay.
  const buffered = [];
  try { while (true) buffered.push(...await active.next()); }
  catch (error) { assert.match(String(error),/Stream ended|terminated|reset/i); }
  const recovered = await observe(await request('orders/stream?order_id='+pending.order_id,undefined,placed!.id));
  const timeline = await recovered.next();
  while (timeline.length<5) timeline.push(...await recovered.next());
  await recovered.close();
  assert.deepEqual(buffered,timeline.slice(1,buffered.length+1));
  assert.deepEqual(timeline.map(e=>e.status),lifecycle);
  const original = await observe(await request(path));
  assert.deepEqual((await original.next()).map(e=>e.status),lifecycle);
  await original.close();
  // The second order contained the previous review's cart plus a new portion.
  // Frequency still favours the original single serving.
  await reorder();
  console.log('Recovered stages',timeline.map(e=>e.status).join(' / '),'and owner-scoped ₹343 previews after both restarts');
});

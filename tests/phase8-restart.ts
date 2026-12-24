import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { openDatabase } from '@twiggy/db';
import type {Group} from '@twiggy/contracts/groups';
import { createApplication } from '../apps/server/src/application.ts';
import { readConfig } from '../apps/server/src/config.ts';
import { resourceRoot } from '../scripts/resources.ts';
import { testDatabase } from './database.ts';
import { lifecycle, offline } from './phase7-fixture.ts';

const config = readConfig(process.env);
if (!isMainThread) {
  const db = openDatabase(workerData.url);
  const server = createApplication(db,{...config,NODE_ENV:'test'},undefined,offline).listen(0,'127.0.0.1');
  await once(server,'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  parentPort!.postMessage('http://127.0.0.1:'+address.port+'/api/');
} else test('shared cart, membership, checkout and tracking survive app and managed database restarts',async t => {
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
  async function customer(){
    const token=(await (await fetch(base+'eval/token',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({city:'Bengaluru',diet:'veg',allergens:[]})})).json()).token;
    assert(token);
    return async(path:string,body?:unknown):Promise<Group>=>{
      const r=await fetch(base+'groups'+path,{method:body?'POST':'GET',body:JSON.stringify(body),
        headers:{'content-type':'application/json',authorization:'Bearer '+token},signal:AbortSignal.timeout(10000)});
      assert.equal(r.status,200);
      return r.json();
    };
  }
  const owner=await customer(),guest=await customer();
  const room=await owner('',{nickname:'Host',name:'Recovery'});
  const path='/'+room.id;
  const added=await guest('/join',{nickname:'Friend',invite:room.invite});
  await guest(path,{action:'set',dish_id:'D0001',quantity:2,version:added.members.find(m=>m.mine)!.version});
  await app!.terminate();
  await launch();
  const resumed=await owner(path);
  assert.equal(resumed.members.length,2);
  assert.equal(resumed.total,686);
  const locked=await owner(path,{action:'close',version:resumed.version});
  const preview=await owner(path,{action:'preview',cart_version:locked.version});
  const active=await owner(path,{action:'approve',confirmation_id:preview.review!.confirmation_id});
  assert.equal(active.delivery?.status,'PLACED');
  console.log('Group recovered on app restart. One approved order before cluster restart.');
  await app!.terminate();
  async function manage(action:'start'|'stop') {
    const child=spawn('powershell.exe',['-NoProfile','-File',join(local,'postgres.ps1'),action],
      {windowsHide:true,stdio:'ignore'});
    const [code]=await once(child,'exit');
    assert.equal(code,0);
  }
  try{await manage('stop');}finally{await manage('start');}
  await launch();
  const result=await guest(path);
  assert.equal(result.total,686);
  assert.equal(result.members.find(m=>m.mine)?.subtotal,686);
  assert.equal(result.delivery?.status,'PLACED');
  const {advanceOrders}=await import('../apps/server/src/commerce/simulator.ts');
  await advanceOrders(db,new Date(Date.now()+300000));
  for(const person of [owner,guest]){
    const delivered=await person(path);
    assert.deepEqual(delivered.delivery?.events.map(e=>e.status),lifecycle);
  }
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM orders')).rows[0].n,1);
  console.log('Both members saw five matching events after the PostgreSQL restart.');
});

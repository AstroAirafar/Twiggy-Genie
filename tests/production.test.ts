import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from 'pg';
import { databaseUrl, openDatabase, poolSettings } from '@twiggy/db';
import { migrate } from '../packages/db/src/migrate.ts';
import { archiveBytes } from '../scripts/archive.ts';
import { createApplication } from '../apps/server/src/application.ts';
import { readConfig } from '../apps/server/src/config.ts';
import { advanceOrders } from '../apps/server/src/commerce/simulator.ts';
import { testDatabase } from './database.ts';
import { buy, lifecycle, observe, offline } from './phase7-fixture.ts';

const origin = 'https://food.example.org';
const cloud = {
  K_SERVICE:'twiggy', PORT:'8080', INSTANCE_CONNECTION_NAME:'project:asia-south1:food',
  DB_NAME:'food', DB_USER:'app', DB_PASS:randomUUID()+'@:/%#?',
  BETTER_AUTH_URL:origin, BETTER_AUTH_SECRET:randomUUID(),
  GOOGLE_CLOUD_PROJECT:'test-project', GOOGLE_CLOUD_LOCATION:'global',
};

test('Cloud Run config, real pg socket parsing and redacted invalid settings', () => {
  const config = readConfig(cloud);
  assert.equal(config.HOST,'0.0.0.0');
  assert.equal(config.PORT,8080);
  const client = new Client({connectionString:config.DATABASE_URL});
  assert.equal(client.host,'/cloudsql/'+cloud.INSTANCE_CONNECTION_NAME);
  assert(client.password === cloud.DB_PASS);
  assert.equal(client.database,'food');
  assert.equal(poolSettings({DB_POOL_MAX:'10'}).max,10);
  assert.throws(()=>poolSettings({DB_POOL_MAX:'2'}),/DB_POOL_MAX/);
  assert.throws(()=>databaseUrl({}),/DATABASE_URL/);
  assert.throws(()=>readConfig({...cloud,DB_PASS:''}),/DB_PASS/);
  assert.throws(()=>readConfig({...cloud,INSTANCE_CONNECTION_NAME:'invalid'}),/INSTANCE_CONNECTION_NAME/);
  for(const url of ['',origin+'/api','http://food.example.org','https://a@food.example.org']) {
    assert.throws(()=>readConfig({...cloud,BETTER_AUTH_URL:url}),/BETTER_AUTH_URL/);
  }
});

test('initialization rejects insecure or absent locations, wrong bytes and missing migrations',async t=>{
  await assert.rejects(archiveBytes({DATASET_URL:'http://example.invalid'}),/DATASET_URL/);
  await assert.rejects(archiveBytes({DATASET_PATH:'missing-'+randomUUID()}),/DATASET_PATH/);
  await assert.rejects(archiveBytes({DATASET_PATH:'package.json'}),/checksum/);
  const dir=mkdtempSync(join(tmpdir(),'twiggy-empty-'));
  const bad=openDatabase('postgresql://127.0.0.1:1/offline',{DB_CONNECT_TIMEOUT_MS:'500'});
  t.after(async()=>{rmdirSync(dir);await bad.close();});
  await assert.rejects(migrate(bad,dir),/Missing migration/);
  await assert.rejects(bad.ping());
});

test('HTTPS auth, shared sessions, per-instance limits, group updates and cross-instance SSE replay', async t=>{
  const fixture=testDatabase(databaseUrl(process.env));
  const {db}=fixture;
  const peer=openDatabase(fixture.url);
  await fixture.prepare();
  const config=readConfig({...cloud,NODE_ENV:'production',TOKEN_REQUESTS_PER_MINUTE:'2',
    GENIE_REQUESTS_PER_MINUTE:'1',MCP_ALLOWED_ORIGINS:'http://localhost:6274'});
  const servers=[db,peer].map(pool=>createApplication(pool,config,undefined,offline).listen(0,'127.0.0.1'));
  t.after(async()=>{
    for(const server of servers){server.close();server.closeAllConnections();}
    await peer.close();
    await fixture.dispose();
  });
  await Promise.all(servers.map(server=>once(server,'listening')));
  assert.deepEqual(await Promise.all([migrate(db),migrate(peer)]),[[],[]]);
  const urls=servers.map(server=>{
    const address=server.address();
    assert(address && typeof address!=='string');
    return 'http://127.0.0.1:'+address.port;
  });
  const request=(n:number,path:string,headers:Record<string,string>={},body?:unknown,method=body?'POST':'GET')=>
    fetch(urls[n]+path,{method,headers:{origin,'content-type':'application/json','x-forwarded-proto':'https',...headers},
      body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  const signup=await request(0,'/api/auth/sign-up/email',{},
    {name:'Diner',email:randomUUID()+'@example.test',password:randomUUID()});
  assert.equal(signup.status,200);
  const session=signup.headers.getSetCookie().find(c=>c.includes('session_token='));
  assert(session && /; Secure/i.test(session) && /HttpOnly/i.test(session));
  const browser={cookie:session.split(';')[0]!};
  assert.equal((await request(1,'/api/me',browser)).status,200);
  await db.pool.query('UPDATE "session" SET "expiresAt"=now()-interval \'1 minute\'');
  assert.equal((await request(1,'/api/me',browser)).status,401);
  for (const [source,status] of [[origin,204],['http://localhost:6274',204],['https://other.example',403]] as const) {
    assert.equal((await request(0,'/mcp',{origin:source},undefined,'OPTIONS')).status,status);
  }
  const profile={city:'Bengaluru',diet:'veg',allergens:[]};
  async function issue(){
    const r=await request(0,'/api/eval/token',{},profile);
    assert.equal(r.status,200);
    return {authorization:'Bearer '+(await r.json()).token};
  }
  const host=await issue(),guest=await issue();
  assert.equal((await request(0,'/api/eval/token',{},profile)).status,429);
  const owner=(await (await request(1,'/api/me',host)).json()).id;
  const group=await (await request(0,'/api/groups',host,{name:'Dinner',nickname:'Host'})).json();
  const path='/api/groups/'+group.id;
  const stream=await request(0,path+'/stream',host);
  const reader=stream.body!.pipeThrough(new TextDecoderStream()).getReader();
  assert.equal((await reader.read()).value,'data: refresh\n\n');
  assert.equal((await request(1,'/api/groups/join',guest,{nickname:'Friend',invite:group.invite})).status,200);
  assert.equal((await reader.read()).value,'data: refresh\n\n');
  await reader.cancel();
  const room=await (await request(0,path,guest)).json();
  assert.equal(room.members.length,2);
  assert(!('address' in room || 'invite' in room));
  assert.equal((await request(0,path+'/suggest',guest,{text:'veg lunch'})).status,200);
  assert.equal((await request(0,path+'/suggest',guest,{text:'veg lunch'})).status,429);
  assert.equal((await request(0,path+'/suggest',host,{text:'veg lunch'})).status,200);
  const order=await buy(db,owner,{D0001:1});
  const first=await observe(await request(0,'/api/orders/stream',host));
  const cursor=(await first.next())[0]!.id;
  await first.close();
  const later=new Date(Date.parse(order.placed_at)+300000);
  await Promise.all([advanceOrders(db,later),advanceOrders(peer,later)]);
  const replay=await observe(await request(1,'/api/orders/stream',{...host,'Last-Event-ID':cursor}));
  try {
    assert.deepEqual([...(await replay.next()),...(await replay.next())].map(e=>e.status),lifecycle);
  } finally {await replay.close();}
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM order_events')).rows[0].n,5);
});

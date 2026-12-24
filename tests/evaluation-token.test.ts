import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { transaction } from '@twiggy/db';
import { createApplication } from '../apps/server/src/application.ts';
import { readConfig } from '../apps/server/src/config.ts';
import { resolveBearer } from '../apps/server/src/identity.ts';
import { connectMcp } from '../apps/server/src/mcp/client.ts';
import { testDatabase } from './database.ts';
import { buy, observe, offline } from './phase7-fixture.ts';

const env = { ...process.env };
delete env.EVAL_TOKEN_TTL_SECONDS;
const defaults = readConfig(env);
const custom = readConfig({ ...env, EVAL_TOKEN_TTL_SECONDS:'120' });
const fixture = testDatabase(defaults.DATABASE_URL);
const { db } = fixture;
const servers: ReturnType<typeof createServer>[] = [];
async function start(config: typeof defaults) {
  const server = createServer();
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  server.on('request', createApplication(db, { ...config, NODE_ENV:'test', PORT:address.port,
    BETTER_AUTH_URL:base }, undefined, offline));
  return base;
}

let base: string, shorter: string;
before(async () => {
  await fixture.prepare();
  base = await start(defaults);
  shorter = await start(custom);
});
after(async () => {
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
  await fixture.dispose();
});

const profile = { diet:'veg', allergens:['peanut'], city:'Bengaluru', budget:500 };
function request(origin: string, path: string, headers: Record<string,string> = {}, body?: unknown) {
  return fetch(origin + path, { method:body === undefined ? 'GET' : 'POST',
    headers:{ 'content-type':'application/json', ...headers }, body:JSON.stringify(body),
    signal:AbortSignal.timeout(20000) });
}
async function issue(origin = base) {
  const response = await request(origin, '/api/eval/token', {}, profile);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(Object.keys(result), ['token']);
  assert(typeof result.token === 'string' && result.token.length === 43);
  const headers = { authorization:'Bearer ' + result.token };
  const me = await request(origin, '/api/me', headers);
  assert.equal(me.status, 200);
  const actor = await me.json();
  assert.equal(actor.kind, 'evaluation');
  return { id:actor.id as string, headers, token:result.token as string };
}
async function age(owner: string, seconds: number) {
  const result = await db.pool.query(`UPDATE bearer_tokens SET expires_at = expires_at - $2::int * interval '1 second'
    WHERE owner_id = $1`, [owner,seconds]);
  assert.equal(result.rowCount, 1);
}

test('token lifetime defaults to one day and rejects invalid or out-of-range seconds', () => {
  assert.equal(defaults.EVAL_TOKEN_TTL_SECONDS, 86400);
  assert.equal(custom.EVAL_TOKEN_TTL_SECONDS, 120);
  assert.equal(readConfig({ ...env, EVAL_TOKEN_TTL_SECONDS:'1' }).EVAL_TOKEN_TTL_SECONDS, 1);
  for (const value of ['', ' ', '0', '-1', '1.5', '1e3', 'abc', 'Infinity', '2147483648']) {
    assert.throws(() => readConfig({ ...env, EVAL_TOKEN_TTL_SECONDS:value }), /EVAL_TOKEN_TTL_SECONDS/);
  }
});

test('default lifetime is exclusive at exactly 24 hours, independent of recent use', async () => {
  const user = await issue();
  // PostgreSQL now() stays fixed across this transaction for an exact equality check.
  await transaction(db.pool, async client => {
    const resolve = () => resolveBearer(client, user.headers.authorization);
    await client.query(`UPDATE bearer_tokens SET expires_at=now()+interval '1 microsecond'
      WHERE owner_id=$1`, [user.id]);
    assert.equal(await resolve(), user.id);
    await client.query("UPDATE bearer_tokens SET expires_at=now() WHERE owner_id=$1", [user.id]);
    assert.equal(await resolve(), null);
  });
  assert.equal((await request(base, '/api/me', user.headers)).status, 401);
});

test('issuance lifetime stays fixed across REST, Genie and MCP despite different instance settings', async () => {
  for (const origin of [base, shorter]) {
    const user = await issue(origin);
    await age(user.id, 30);
    const client = await connectMcp(new URL('/mcp', shorter), user.token);
    try {
      assert.equal(client.tools.length, 8);
      assert((await client.call('view_cart')).data);
    } finally { await client.close(); }
    const thread = await request(shorter, '/api/genie', user.headers, {});
    assert.equal(thread.status, 200);
    const path = '/api/genie/' + (await thread.json()).id;
    // Loading a thread also uses the request-scoped internal MCP grant.
    assert.equal((await request(shorter, path, user.headers)).status, 200);
    await age(user.id, 121);
    const after = origin === shorter ? 401 : 200;
    for (const app of [base,shorter]) {
      assert.equal((await request(app, '/api/me',user.headers)).status,after);
      if (after===401) assert.equal((await request(app,'/mcp',user.headers,{})).status,401);
    }
    if (origin === base) await age(user.id, 86400);
    for (const route of ['/api/me','/api/session','/api/profile','/api/cart','/api/orders',
      '/api/orders/stream','/api/genie',path]) {
      assert.equal((await request(shorter, route, user.headers)).status, 401, route);
    }
    for (const route of ['/api/cart/items','/api/orders/place','/api/genie',path,'/mcp']) {
      const response = await request(shorter, route, user.headers, {});
      assert.equal(response.status, 401, route);
      if (route === '/mcp') assert.match(response.headers.get('www-authenticate')!, /^Bearer /);
    }
  }
});

test('an expired bearer cannot borrow a valid browser session or invalidate it', async () => {
  const person = { name:'Shopper', email:randomUUID()+'@example.test', password:randomUUID() };
  const signup = await request(shorter, '/api/auth/sign-up/email', { origin:shorter }, person);
  assert.equal(signup.status, 200);
  const cookie = signup.headers.getSetCookie().find(c => c.startsWith('better-auth.session_token='))?.split(';')[0];
  assert(cookie);
  const browser = await (await request(shorter, '/api/me', { cookie })).json();
  assert.equal(browser.kind, 'browser');
  const user = await issue(shorter);
  await age(user.id, 121);
  for (const route of ['/api/me','/api/session','/api/orders/stream']) {
    assert.equal((await request(shorter, route, { cookie, ...user.headers })).status, 401);
  }
  assert.equal((await (await request(shorter, '/api/session', { cookie })).json()).id, browser.id);
  assert.equal(await (await request(shorter, '/api/session')).json(), null);
});

test('SSE closes before a private update after expiry and refuses replay', async () => {
  const user = await issue(shorter);
  const path = '/api/orders/stream';
  const stream = await observe(await request(shorter, path, user.headers));
  try {
    assert.deepEqual(await stream.next(), []);
    await age(user.id, 121);
    const order = await buy(db, user.id, { D0001:1 });
    await assert.rejects(stream.next(), /Stream ended/);
    const replay = await request(shorter, path, { ...user.headers, 'Last-Event-ID':order.events[0]!.id });
    assert.equal(replay.status, 401);
  } finally { await stream.close(); }
});

test('an idle SSE connection closes on the next heartbeat after expiry', async () => {
  const user = await issue(shorter);
  const stream = await observe(await request(shorter, '/api/orders/stream', user.headers));
  try {
    assert.deepEqual(await stream.next(), []);
    await age(user.id, 121);
    await assert.rejects(stream.next(), /Stream ended/);
  } finally { await stream.close(); }
});

test('expiry leaves profile, thread and orders intact while a fresh token starts isolated', async () => {
  const user = await issue();
  const order = await buy(db, user.id, { D0001:1 });
  const thread = await (await request(base, '/api/genie', user.headers, {})).json();
  await age(user.id, 86401);
  assert.equal((await request(base, '/api/orders', user.headers)).status, 401);
  const fresh = await issue();
  assert.notEqual(fresh.id, user.id);
  assert.deepEqual((await (await request(base, '/api/orders', fresh.headers)).json()).orders, []);
  for (const path of ['/api/orders/'+order.order_id, '/api/genie/'+thread.id]) {
    assert.equal((await request(base, path, fresh.headers)).status, 404);
  }
  const saved = await db.pool.query(`SELECT p.city FROM identities i JOIN profiles p ON p.owner_id=i.id
    JOIN orders o ON o.owner_id=i.id JOIN genie_threads t ON t.owner_id=i.id
    WHERE i.id=$1 AND o.id=$2 AND t.id=$3`, [user.id,order.order_id,thread.id]);
  assert.equal(saved.rows[0]?.city, profile.city);
});

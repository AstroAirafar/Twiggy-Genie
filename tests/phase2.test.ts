import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import express from 'express';
import { getMigrations } from 'better-auth/db/migration';
import { city, currentUser, diet, allergen, evaluationToken, profileResponse } from '@twiggy/contracts';
import { transaction } from '@twiggy/db';
import { migrate } from '../packages/db/src/migrate.ts';
import { createApp } from '../apps/server/src/app.ts';
import { createApi } from '../apps/server/src/api.ts';
import { issueBearer, resolveBearer } from '../apps/server/src/identity.ts';
import { readConfig } from '../apps/server/src/config.ts';
import { seedCatalog, verifyCatalog } from '../scripts/catalog.ts';
import { intents } from '../scripts/verify-data.ts';
import { testDatabase } from './database.ts';

const config = readConfig(process.env);
const fixture = testDatabase(config.DATABASE_URL);
const db = fixture.db;
const router = express.Router();
let origin: string;
let stop: (() => void) | undefined;

before(async () => {
  await fixture.prepare();
  const server = createApp(db.ping, router).listen(0, '127.0.0.1');
  stop = () => { server.close(); };
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  origin = 'http://127.0.0.1:' + address.port;
  router.use(createApi(db, { ...config, BETTER_AUTH_URL: origin, NODE_ENV: 'test' }));
});

after(async () => {
  stop?.();
  await fixture.dispose();
});

const example = { diet: 'veg', city: 'Bengaluru', allergens: ['peanut'], budget: 500 };
async function api(path: string, body?: unknown, auth = '', status = 200, source = origin) {
  const headers = new Headers({ origin: source });
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (auth) headers.set(auth.startsWith('better-auth.') ? 'cookie' : 'authorization', auth);
  const response = await fetch(origin + '/api/' + path, {
    method: body === undefined ? 'GET' : path === 'profile' ? 'PUT' : 'POST',
    body: JSON.stringify(body), headers,
  });
  assert.equal(response.status, status, path + ' returned ' + response.status);
  return response;
}
async function me(auth: string) {
  return currentUser.parse(await (await api('me', undefined, auth)).json());
}
async function issue(input: unknown) {
  const res = await api('eval/token', input);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.has('set-cookie'), false);
  return 'Bearer ' + evaluationToken.parse(await res.json()).token;
}
const account = (name: string) => ({
  name, email: name + '@example.test', password: randomBytes(18).toString('hex'),
});
async function login(person: ReturnType<typeof account>, register = true) {
  const { email, password } = person;
  const res = await api(register ? 'auth/sign-up/email' : 'auth/sign-in/email', register ? person : { email, password });
  const session = res.headers.getSetCookie().find(cookie => cookie.startsWith('better-auth.session_token='));
  assert(session && /HttpOnly/i.test(session));
  return session.split(';')[0]!;
}

test('fresh migration is repeatable, matches Better Auth and detects history drift', async () => {
  assert.deepEqual(await migrate(db), []);
  const plan = await getMigrations({ database: db.pool, emailAndPassword: { enabled: true } });
  assert.deepEqual(plan.schemaProblems, []);
  assert.deepEqual(plan.toBeCreated, []);
  assert.deepEqual(plan.toBeAdded, []);
  assert.deepEqual(plan.toBeAddedIndexes, []);
  assert.deepEqual(plan.unsafeChanges, []);
  const { rows } = await db.pool.query('SELECT * FROM schema_migrations ORDER BY name');
  await db.pool.query("UPDATE schema_migrations SET checksum = 'changed' WHERE name = $1", [rows[0].name]);
  await assert.rejects(migrate(db), /history mismatch/);
  await db.pool.query('UPDATE schema_migrations SET checksum = $1 WHERE name = $2', [rows[0].checksum, rows[0].name]);
});

test('all fields match JSON, R001 includes D0001 and constraints reject orphans', async () => {
  assert.deepEqual(await verifyCatalog(db.pool), { restaurants: 120, dishes: 3000, matched: true });
  const menu = await db.pool.query("SELECT id FROM dishes WHERE restaurant_id='R001' ORDER BY id");
  assert.equal(menu.rowCount, 25);
  assert.equal(menu.rows[0].id, 'D0001');
  await assert.rejects(db.pool.query("UPDATE dishes SET restaurant_id='missing' WHERE id='D0001'"), { code: '23503' });
  await assert.rejects(db.pool.query("UPDATE dishes SET spice_level=-1 WHERE id='D0001'"), { code: '23514' });
});

test('signup, duplicate, wrong password, persisted session, logout and login', async () => {
  const alice = account('alice');
  const cookie = await login(alice);
  const identity = await me(cookie);
  assert.equal(identity.kind, 'browser');
  assert.equal(identity.user?.email, alice.email);
  assert.equal(identity.profile, null);
  assert.deepEqual(await me(cookie), identity);
  assert.notEqual((await db.pool.query('SELECT password FROM account')).rows[0].password, alice.password);
  await api('auth/sign-up/email', alice, '', 422);
  await api('auth/sign-in/email', { email: alice.email, password: 'incorrect-password' }, '', 401);
  await api('profile', example, cookie);
  await api('auth/sign-out', {}, cookie);
  await api('me', undefined, cookie, 401);
  const next = await me(await login(alice, false));
  assert.equal(next.id, identity.id);
  assert.equal(next.profile?.budget, 500);
  await assert.rejects(issueBearer(db.pool, next.id), /Evaluation identity required/);
});

test('two simultaneous accounts can only read and edit their own profile', async () => {
  const [a, b] = await Promise.all([login(account('bea')), login(account('cora'))]);
  const [one, two] = await Promise.all([me(a), me(b)]);
  assert.notEqual(one.id, two.id);
  const manual = { ...example, address: '17 Lake Road', lat: 0, lng: 0 };
  await Promise.all([api('profile', manual, a), api('profile', { ...example, budget: 850 }, b)]);
  const saved = profileResponse.parse(await (await api('profile', undefined, a)).json());
  assert.deepEqual(saved.profile, { ...manual, estimated: false, version: 1 });
  await api('profile', { ...manual, owner_id: two.id }, a, 400);
  await api('profile', { ...manual, address: '19 Lake Road', lat: 13, lng: 77, budget: 250 }, a);
  assert.equal((await me(a)).profile?.version, 2);
  assert.equal((await me(b)).profile?.budget, 850);
  assert.equal((await me(b)).profile?.address, null);
  await api('profile/' + two.id, undefined, a, 404);
  await api('profile', example, a, 403, 'https://untrusted.example');
  const mixed = await fetch(origin + '/api/me', { headers: { cookie: a, authorization: 'Bearer bad' } });
  assert.equal(mixed.status, 401);
});

test('identical anonymous evaluation requests create independent users and tokens', async () => {
  const [a, b] = await Promise.all([issue(example), issue(example)]);
  assert.notEqual(a, b);
  const [one, two] = await Promise.all([me(a), me(b)]);
  assert.notEqual(one.id, two.id);
  assert.equal(one.kind, 'evaluation');
  assert.equal(one.user, null);
  assert.equal(await resolveBearer(db.pool, a, config.EVAL_TOKEN_TTL_SECONDS), one.id);
  assert.equal(await resolveBearer(db.pool, b, config.EVAL_TOKEN_TTL_SECONDS), two.id);
  const center = await db.pool.query('SELECT avg(lat) AS lat, avg(lng) AS lng FROM restaurants WHERE city=$1', [example.city]);
  assert.deepEqual(one.profile, { ...example, ...center.rows[0], address: null, version: 1, estimated: true });
  await api('profile', { ...example, allergens: [], budget: 0 }, a);
  assert.equal((await me(a)).profile?.budget, 0);
  assert.deepEqual(await me(b), two);
  const stored = await db.pool.query('SELECT octet_length(digest) AS bytes FROM bearer_tokens WHERE owner_id=$1', [one.id]);
  assert.equal(stored.rows[0].bytes, 32);
});

test('every city and diet accepts empty or multiple allergens and missing budget', async () => {
  for (const place of city.options) {
    for (const choice of diet.options) {
      const input = { city: place, diet: choice, allergens: choice === 'veg' ? [] : allergen.options };
      const { profile } = await me(await issue(input));
      assert(profile?.estimated);
      assert.deepEqual(profile, { ...profile, ...input, budget: null, address: null });
    }
  }
});

test('all 40 original intent profiles work without extra required fields', async () => {
  for (const { profile } of intents) {
    const actual = (await me(await issue(profile))).profile;
    assert.deepEqual(actual, { ...actual, ...profile, budget: profile.budget ?? null });
  }
});

test('invalid credentials and profile input fail without partial writes', async () => {
  for (const auth of ['', 'Basic abc', 'Bearer bad', 'Bearer ' + 'a'.repeat(43)]) {
    await api('me', undefined, auth, 401);
    await api('profile', undefined, auth, 401);
    await api('profile', example, auth, 401);
  }
  const bearer = await issue(example);
  const count = async () => (await db.pool.query('SELECT count(*) FROM identities')).rows[0].count;
  const initial = await count();
  for (const bad of [{ diet: 'fish' }, { city: 'Unknown' }, { allergens: ['unknown'] }, { budget: -1 }]) {
    await api('eval/token', { ...example, ...bad }, '', 400);
  }
  for (const bad of [{ lat: 20 }, { lat: 91, lng: 120 }, { userId: 'external' }, { lng: 190, lat: 20 }]) {
    await api('profile', { ...example, ...bad }, bearer, 400);
  }
  assert.equal((await me(bearer)).profile?.version, 1);
  await assert.rejects(transaction(db.pool, async client => {
    await client.query("INSERT INTO identities (kind) VALUES ('evaluation')");
    throw new Error('abort');
  }), /abort/);
  assert.equal(await count(), initial);
});

test('repeat seeding restores changed catalog data and preserves profiles, sessions and tokens', async () => {
  const cookie = await login(account('dara'));
  await api('profile', example, cookie);
  const token = await issue(example);
  const before = await Promise.all([me(cookie), me(token)]);
  await db.pool.query("UPDATE dishes SET name='drift' WHERE id='D0001'");
  await seedCatalog(db);
  await seedCatalog(db);
  assert.deepEqual(await Promise.all([me(cookie), me(token)]), before);
});

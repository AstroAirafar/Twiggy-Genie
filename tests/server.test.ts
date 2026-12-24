import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../apps/server/src/app.ts';
import { readConfig, modelId } from '../apps/server/src/config.ts';
import { openDatabase } from '@twiggy/db';

test('configuration validates URLs and ports without printing credentials', () => {
  const env = { BETTER_AUTH_SECRET: 'a'.repeat(32), DATABASE_URL: 'postgresql://user:secret@localhost/db' };
  assert.throws(() => readConfig({ ...env, BETTER_AUTH_SECRET: '' }), /BETTER_AUTH_SECRET/);
  assert.equal(readConfig(env).PORT, 3000);
  assert.equal(modelId({ MODEL_ID: 'test-model' }), 'test-model');
  assert.throws(() => readConfig({ ...env, PORT: '65536' }), /PORT/);
  assert.throws(() => readConfig({ ...env, DATABASE_URL: 'https://secret' }), /DATABASE_URL$/);
});

test('liveness stays up during a database outage and readiness recovers', async t => {
  let offline = true;
  const app = createApp(async () => {
    if (offline) throw new Error('sensitive connection detail');
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const get = (path: string) => fetch('http://127.0.0.1:' + address.port + path);
  assert.deepEqual(await (await get('/healthz')).json(), { status: 'ok' });
  const unavailable = await get('/readyz');
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { status: 'unavailable', database: 'unavailable' });
  offline = false;
  const ready = await get('/readyz');
  assert.equal(ready.status, 200);
  assert.equal(ready.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await ready.json(), { status: 'ready', database: 'connected' });
  assert.equal((await get('/unknown')).status, 404);
});

test('configured PostgreSQL accepts a real query', async t => {
  const db = openDatabase(readConfig(process.env).DATABASE_URL);
  t.after(() => db.close());
  await db.ping();
});

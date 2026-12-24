import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { connectMcp } from '../apps/server/src/mcp/client.ts';
import { orderResult, placementResult, previewResult, cartResult } from '@twiggy/contracts/commerce';
import { join } from 'node:path';
import { test } from 'node:test';
import { currentUser, evaluationToken } from '@twiggy/contracts';
import { openDatabase } from '@twiggy/db';
import { resourceRoot } from '../scripts/resources.ts';
import { seedCatalog, verifyCatalog } from '../scripts/catalog.ts';

// Opt in explicitly. Never restart a remote server or a different local cluster.
test('preview recovers after local PostgreSQL restart with session, profile and token intact', async t => {
  const db = openDatabase(process.env.DATABASE_URL!);
  let owners: string[] = [];
  t.after(async () => {
    try {
      if (owners.length) {
        await db.pool.query('DELETE FROM "user" WHERE id = (SELECT auth_user_id FROM identities WHERE id=$1)', [owners[0]]);
        await db.pool.query("DELETE FROM identities WHERE id=$1 AND kind='evaluation'", [owners[1]]);
      }
    } finally {
      await db.close();
    }
  });
  const local = join(resourceRoot, 'Local');
  const cluster = await db.pool.query('SHOW data_directory');
  assert.equal(realpathSync(cluster.rows[0].data_directory), realpathSync(join(local, 'postgres/pgdata')));
  const origin = 'http://127.0.0.1:4173';
  const input = { diet: 'jain', city: 'Delhi', allergens: ['soy'], budget: 420 };
  async function post(path: string, body: unknown, cookie?: string) {
    const res = await fetch(origin + '/api/' + path, {
      headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      method: cookie ? 'PUT' : 'POST', body: JSON.stringify(body),
    });
    assert.equal(res.status, 200);
    return res;
  }
  const signup = await post('auth/sign-up/email', {
    name: 'Restart test', email: randomUUID() + '@example.test', password: randomBytes(16).toString('hex'),
  });
  const cookie = signup.headers.getSetCookie()[0]!.split(';')[0]!;
  await post('profile', { ...input, address: '15 Park Road' }, cookie);
  const { token } = evaluationToken.parse(await (await post('eval/token', input)).json());
  async function snapshot() {
    const browser = await fetch(origin + '/api/me', { headers: { cookie } });
    const bearer = await fetch(origin + '/api/me', { headers: { authorization: 'Bearer ' + token } });
    return [currentUser.parse(await browser.json()), currentUser.parse(await bearer.json())] as const;
  }
  const before = await snapshot();
  assert.equal(before[0].profile?.address, '15 Park Road');
  assert.equal(before[1].profile?.budget, input.budget);
  assert.notEqual(before[0].id, before[1].id);
  owners = before.map(user => user.id);
  const existing = await db.pool.query('SELECT id FROM identities WHERE id = ANY($1::uuid[])', [owners]);
  assert.equal(existing.rowCount, 2);
  async function commerce(path: string, body?: object) {
    const res = await fetch(origin + '/api/' + path, {
      headers: { origin, cookie, 'content-type': 'application/json' },
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    });
    assert.equal(res.status, 200, path);
    return res.json();
  }
  async function place() {
    await commerce('cart/items', { dish_id: 'D0004' });
    const { confirmation_id } = await commerce('orders/preview', {});
    const result = await commerce('orders/place', { confirmation_id });
    return orderResult.parse(result.order);
  }
  const endpoint = new URL('/mcp', origin);
  const client = await connectMcp(endpoint, token);
  async function mcpOrder() {
    await client.call('add_to_cart', { dish_id: 'D0004' });
    const { confirmation_id } = previewResult.parse((await client.call('preview_order')).data);
    const placed = placementResult.parse((await client.call('place_order', { confirmation_id })).data);
    assert.equal(placed.code, 'PLACED');
    return { order_id: placed.order.order_id };
  }
  const cancelledId = await mcpOrder();
  const stoppedMcp = orderResult.parse((await client.call('cancel_order', cancelledId)).data);
  assert.equal(stoppedMcp.status, 'CANCELLED');
  const activeId = await mcpOrder();
  const retained = cartResult.parse((await client.call('add_to_cart', { dish_id: 'D0009' })).data);
  await client.close();
  async function recoverMcp() {
    const fresh = await connectMcp(endpoint, token, 'legacy');
    try {
      assert.deepEqual((await fresh.call('view_cart')).data, retained);
      assert.deepEqual((await fresh.call('track_order', cancelledId)).data, stoppedMcp);
      const active = orderResult.parse((await fresh.call('track_order', activeId)).data);
      assert.equal(active.order_id, activeId.order_id);
      return active;
    } finally {
      await fresh.close();
    }
  }
  const cancelled = await place();
  await commerce('orders/' + cancelled.order_id + '/cancel', {});
  const active = await place();
  const cart = await commerce('cart/items', { dish_id: 'D0009', quantity: 9 });
  const preview = await commerce('orders/preview', { accept_default_overrun: true });
  const challenge = await commerce('orders/place', { confirmation_id: preview.confirmation_id });
  assert.equal(challenge.code, 'RECONFIRM_REQUIRED');
  await seedCatalog(db);
  const manage = (action: 'start' | 'stop') => execFileSync('powershell.exe',
    ['-NoProfile', '-File', join(local, 'postgres.ps1'), action], { windowsHide: true, stdio: 'ignore' });
  try {
    manage('stop');
    assert.equal((await fetch(origin + '/healthz')).status, 200);
    assert.equal((await fetch(origin + '/readyz')).status, 503);
  } finally {
    manage('start');
  }
  assert.equal((await fetch(origin + '/readyz')).status, 200);
  assert.deepEqual(await snapshot(), before);
  await verifyCatalog(db.pool);
  await recoverMcp();
  const previewProcess = (action: string) => execFileSync('powershell.exe',
    ['-NoProfile', '-File', join(local, 'preview.ps1'), action], { windowsHide: true, stdio: 'ignore' });
  previewProcess('stop');
  previewProcess('start');
  await delay(1200);
  assert.deepEqual(await snapshot(), before);
  await recoverMcp();
  assert.deepEqual(await commerce('cart'), cart);
  assert.deepEqual(await commerce('orders/place', { confirmation_id: preview.confirmation_id }), challenge);
  const placed = await commerce('orders/place', {
    confirmation_id: preview.confirmation_id, second_token: challenge.second_token,
  });
  assert.equal(placed.order.total, 2052);
  const step = (await db.pool.query('SELECT step_ms FROM orders WHERE id=$1', [active.order_id])).rows[0].step_ms;
  const deadline = Date.now() + step * 4 + 10000;
  const expected = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
  for (const id of [active.order_id, placed.order.order_id]) {
    let order = orderResult.parse(await commerce('orders/' + id));
    while (order.status !== 'DELIVERED' && Date.now() < deadline) {
      await delay(500);
      order = orderResult.parse(await commerce('orders/' + id));
    }
    assert.deepEqual(order.events.map(e => e.status), expected);
    console.log('Recovered order events', order.events.map(e => [e.status, e.occurred_at]));
  }
  const stopped = orderResult.parse(await commerce('orders/' + cancelled.order_id));
  assert.equal(stopped.status, 'CANCELLED');
  assert.equal(stopped.events.at(-1)?.status, 'CANCELLED');
  assert.equal((await commerce('orders')).orders.length, 3);
  assert.deepEqual((await recoverMcp()).events.map(e => e.status), expected);
});

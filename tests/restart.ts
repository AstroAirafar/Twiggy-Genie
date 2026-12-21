import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { currentUser, evaluationToken } from '@twiggy/contracts';
import { openDatabase } from '@twiggy/db';
import { resourceRoot } from '../scripts/resources.ts';
import { seedCatalog, verifyCatalog } from '../scripts/catalog.ts';

// Opt in explicitly. Never restart a remote server or a different local cluster.
test('preview recovers after local PostgreSQL restart with session, profile and token intact', async t => {
  const db = openDatabase(process.env.DATABASE_URL!);
  t.after(() => db.close());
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
  const owners = before.map(user => user.id);
  const existing = await db.pool.query('SELECT id FROM identities WHERE id = ANY($1::uuid[])', [owners]);
  assert.equal(existing.rowCount, 2);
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
  await db.pool.query('DELETE FROM "user" WHERE id = (SELECT auth_user_id FROM identities WHERE id=$1)', [owners[0]]);
  await db.pool.query("DELETE FROM identities WHERE id=$1 AND kind='evaluation'", [owners[1]]);
});

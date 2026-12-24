import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before } from 'node:test';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { currentUser, evaluationToken, type ProfileInput } from '@twiggy/contracts';
import {
  cartResult, menuResult, orderResult, placementResult, previewResult, restaurantResults, type Filters,
} from '@twiggy/contracts/commerce';
import { createApplication } from '../apps/server/src/application.ts';
import { readConfig } from '../apps/server/src/config.ts';
import { connectMcp } from '../apps/server/src/mcp/client.ts';
import { resourceRoot } from '../scripts/resources.ts';
import { testDatabase } from './database.ts';

export function capture(name: string, data: unknown) {
  if (process.env.CAPTURE_PHASE4 !== '1') return;
  const dir = join(resourceRoot, 'Screenshots', 'Phase4');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name + '.json'), JSON.stringify(data, null, 2) + '\n');
}

const config = readConfig(process.env);
const fixture = testDatabase(config.DATABASE_URL);
export const db = fixture.db;
export const sql = db.pool;
export let base: string;
export let endpoint: URL;
const clients = new Set<Awaited<ReturnType<typeof connectMcp>>>();
let stop: (() => void) | undefined;
before(async () => {
  await fixture.prepare();
  const app = createApplication(db, { ...config, NODE_ENV: 'test', ORDER_STEP_MS: 60000 });
  const server = app.listen(0, '127.0.0.1');
  stop = () => { server.close(); server.closeAllConnections(); };
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  base = 'http://127.0.0.1:' + address.port;
  endpoint = new URL('/mcp', base);
});
after(async () => {
  await Promise.allSettled([...clients].map(c => c.close()));
  stop?.();
  await fixture.dispose();
});

export async function connect(token: string, mode: 'auto' | 'legacy' = 'auto') {
  const client = await connectMcp(endpoint, token, mode);
  clients.add(client);
  return client;
}

export async function shopper(prefs: Partial<ProfileInput> = {}) {
  const profile = { diet: 'veg', city: 'Bengaluru', allergens: [], ...prefs };
  const created = await fetch(base + '/api/eval/token', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(profile),
  });
  assert.equal(created.status, 200);
  const { token } = evaluationToken.parse(await created.json());
  const headers = { authorization: 'Bearer ' + token };
  async function api(path: string, method = 'GET', body?: unknown, expected = 200) {
    const res = await fetch(base + '/api/' + path, {
      method, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(res.status, expected, path);
    return res.json();
  }
  const me = currentUser.parse(await api('me'));
  assert.equal(me.kind, 'evaluation');
  assert.equal(me.profile?.diet, profile.diet);
  assert.equal(me.profile?.city, profile.city);
  assert.deepEqual(me.profile?.allergens, profile.allergens);
  assert.equal(me.profile?.budget, profile.budget ?? null);
  const client = await connect(token);
  const calls: string[] = [];
  async function ok(name: string, args: Record<string, unknown> = {}) {
    const { data, error, text, durationMs } = await client.call(name, args);
    assert(durationMs >= 0);
    assert(data, name + ' failed ' + error?.code + ' ' + error?.message);
    assert.deepEqual(JSON.parse(text), data);
    calls.push(name + ' ' + (data.code ?? data.status ?? data.total ?? 'OK'));
    return data;
  }
  async function fail(code: string, name: string, args: Record<string, unknown> = {}) {
    const { data, error } = await client.call(name, args);
    assert.equal(data, undefined, name);
    assert.equal(error?.code, code, name + ' ' + error?.message);
    assert(error?.message);
    calls.push(name + ' ' + code);
  }
  async function state() {
    return (await sql.query(`
      SELECT (SELECT count(*)::int FROM cart_items i JOIN carts c ON c.id=i.cart_id WHERE c.owner_id=$1) AS lines,
        (SELECT count(*)::int FROM order_previews WHERE owner_id=$1) AS previews,
        (SELECT count(*)::int FROM order_previews WHERE owner_id=$1 AND consumed_at IS NOT NULL) AS consumed,
        (SELECT count(*)::int FROM orders WHERE owner_id=$1) AS orders`, [me.id])).rows[0];
  }
  const edit = async (args: Record<string, unknown>) => cartResult.parse(await ok('add_to_cart', args));
  const place = async (confirmation_id: string, second_token?: string) =>
    placementResult.parse(await ok('place_order', { confirmation_id, second_token }));
  return {
    client, token, headers, me, calls, api, ok, fail, state, edit, place,
    search: async (filters: Filters = {}) => restaurantResults.parse(await ok('search_restaurants', filters)).restaurants,
    menu: async (restaurant_id: string, filters: Filters = {}) =>
      menuResult.parse(await ok('get_menu', { restaurant_id, ...filters })),
    add: (dish_id: string, quantity?: number) => edit({ dish_id, quantity }),
    cart: async () => cartResult.parse(await ok('view_cart')),
    preview: async (args = {}) => previewResult.parse(await ok('preview_order', args)),
    commit: async (confirmation_id: string, second_token?: string) => {
      const result = await place(confirmation_id, second_token);
      assert.equal(result.code, 'PLACED');
      return result.order;
    },
    track: async (order_id: string) => orderResult.parse(await ok('track_order', { order_id })),
    cancel: async (order_id: string) => orderResult.parse(await ok('cancel_order', { order_id })),
  };
}

export type Shopper = Awaited<ReturnType<typeof shopper>>;

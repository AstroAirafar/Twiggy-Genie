import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { after, before } from 'node:test';
import type { ProfileInput } from '@twiggy/contracts';
import type { Action, ChatEvent, Thread, Turn } from '@twiggy/contracts/genie';
import { createApplication } from '../apps/server/src/application.ts';
import { readConfig } from '../apps/server/src/config.ts';
import type { Provider } from '../apps/server/src/genie/model.ts';
import { testDatabase } from './database.ts';

export function setup(provider?: Provider, stepMs = 60000) {
  const config = readConfig(process.env);
  const fixture = testDatabase(config.DATABASE_URL);
  const db = fixture.db;
  let origin: string;
  let stop: (() => void) | undefined;
  before(async () => {
    await fixture.prepare();
    const server = createApplication(db, { ...config, NODE_ENV: 'test', ORDER_STEP_MS: stepMs }, undefined, provider)
      .listen(0,'127.0.0.1');
    stop = () => { server.close(); server.closeAllConnections(); };
    await once(server,'listening');
    const addr = server.address();
    assert(addr && typeof addr !== 'string');
    origin = 'http://127.0.0.1:' + addr.port;
  });
  after(async () => { stop?.(); await fixture.dispose(); });
  async function shopper(profile: Partial<ProfileInput> = {}, record?: (turn: Turn, events: ChatEvent[]) => void) {
    const {address,lat,lng,...preferences} = profile;
    const data = {city:'Bengaluru',diet:'veg',allergens:[],...preferences};
    const res = await fetch(origin + '/api/eval/token', { method: 'POST', headers: { 'content-type':'application/json' },
      body: JSON.stringify(data) });
    assert.equal(res.status,200);
    const token: string = (await res.json()).token;
    const headers = { 'content-type':'application/json', authorization: 'Bearer ' + token };
    function request(path: string, body?: unknown, method?: string) {
      return fetch(origin + '/api/' + path, { method: method ?? (body ? 'POST' : 'GET'), headers, body: JSON.stringify(body) });
    }
    if (address || lat != null || lng != null) {
      assert.equal((await request('profile',{...data,address,lat,lng},'PUT')).status,200);
    }
    const me = await (await request('me')).json();
    const info = await (await request('genie',{})).json();
    let path = 'genie/' + info.id;
    let thread: Thread = await (await request(path)).json();
    async function submit(input: Action | string) {
      const action = typeof input === 'string' ? { kind:'message', text:input } : input;
      const payload = { request_id: randomUUID(), revision:thread.revision, action };
      const response = await request(path,payload);
      assert.equal(response.status,200);
      const raw = await response.text();
      assert(!/confirmation_id|second_token|thoughtSignature|Bearer /.test(raw));
      const events: ChatEvent[] = raw.trim().split('\n').map(line => JSON.parse(line));
      const last = events.at(-1);
      assert(last?.type === 'done', JSON.stringify(last));
      thread = last.thread;
      const turn = thread.turns.at(-1)!;
      assert.equal(thread.revision,payload.revision + 1);
      assert.equal(turn.traces.length,turn.metrics.mcpCalls);
      assert.equal(turn.text,events.flatMap(e => e.type === 'text' ? [e.text] : []).join(''));
      record?.(turn,events);
      return { ...thread, turn, events, payload };
    }
    async function count() {
      return (await db.pool.query('SELECT count(*)::int AS count FROM orders WHERE owner_id=$1',[me.id])).rows[0].count;
    }
    async function connect() {
      const {connectMcp} = await import('../apps/server/src/mcp/client.ts');
      return connectMcp(new URL(origin + '/mcp'),token);
    }
    async function newChat() {
      path = 'genie/' + (await (await request('genie',{})).json()).id;
      thread = await (await request(path)).json();
    }
    function stream(cursor?: string, order?: string) {
      return fetch(origin + '/api/orders/stream' + (order ? '?order_id='+order : ''), {
        headers:{ ...headers, ...(cursor ? {'Last-Event-ID':cursor} : {}) }, signal:AbortSignal.timeout(90000),
      });
    }
    return { me, get path(){ return path; }, stream, newChat, request, submit, count, connect, reload: async () => thread = await (await request(path)).json() };
  }
  return { db, shopper, base: () => origin };
}

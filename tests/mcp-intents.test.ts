import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkIntents } from '../evals/commerce.ts';
import { intents } from '../scripts/verify-data.ts';
import { capture, shopper, sql } from './mcp-fixture.ts';

test('40 supplied profiles and requests through MCP against the independent catalog calculation', async () => {
  const actors = [];
  // Adapt the shared test fixtures to tools. No commerce HTTP requests are sent here.
  const probes: { u: Awaited<ReturnType<typeof shopper>>; pending?: string; total?: number }[] = [];
  const evidence = await checkIntents(async profile => {
    const u = await shopper(profile);
    const probe: typeof probes[number] = { u };
    probes.push(probe);
    return {
      search: async filter => (await u.search(filter)).flatMap(r => r.dishes.map(dish => ({ dish }))),
      async ok(path, _method, body) {
        if (path === '/cart/items') return u.edit(body as Record<string, unknown>);
        if (path === '/orders/preview') {
          const preview = await u.preview();
          probe.pending = preview.confirmation_id;
          probe.total = preview.total;
          return preview;
        }
        assert.equal(path, '/orders');
        const state = await u.state();
        assert.equal(state.orders, 0);
        assert.equal(state.consumed, 0);
        assert.equal(state.previews, Number(!!probe.pending));
        return { orders: (await sql.query('SELECT id FROM orders WHERE owner_id=$1', [u.me.id])).rows };
      },
      async fail(code, path, _method, body) {
        const name = { '/cart/items':'add_to_cart', '/orders/preview':'preview_order', '/orders/place':'place_order' }[path];
        assert(name);
        await u.fail(code === 'INVALID_INPUT' ? 'TOOL_ERROR' : code, name, body as Record<string, unknown>);
      },
    };
  });
  assert.equal(evidence.length, 40);
  for (const [i,row] of evidence.entries()) {
    const { u, pending, total } = probes[i]!;
    assert.equal(!!pending, row.outcome === 'available');
    let confirmation = 'No selection or preview. No order.';
    if (pending) {
      const result = await u.place(pending);
      assert(result.code !== 'DECLINED');
      const order = result.code === 'RECONFIRM_REQUIRED' ? await u.commit(pending, result.second_token) : result.order;
      assert.equal(order.total, total);
      assert.deepEqual(await u.track(order.order_id), order);
      confirmation = 'Missing ID rejected. Synthetic approval' + (result.code === 'PLACED' ? '' : ' twice') + ', placed and tracked.';
    }
    const state = await u.state();
    assert.equal(state.orders, Number(!!pending));
    assert.equal(state.consumed, state.orders);
    actors.push({ ...row, expected: intents[i]!.expect, confirmation, calls: u.calls, state, result: 'PASS' });
    await u.client.close();
  }
  capture('intent-checks', actors);
});

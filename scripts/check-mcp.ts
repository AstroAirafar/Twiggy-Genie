import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

// Disposable loopback service for transport checks. No commerce routes or data.
const handler = toNodeHandler(createMcpHandler(() => {
  const server = new McpServer({ name: 'twiggy-transport-check', version: '1.0.0' });
  server.registerTool('ping', {
    description: 'Check that a structured result crosses the transport.',
    inputSchema: z.object({}),
    outputSchema: z.object({ ok: z.boolean() }),
  }, () => ({
    content: [{ type: 'text', text: '{"ok":true}' }],
    structuredContent: { ok: true },
  }));
  return server;
}));

const http = createServer((req, res) => {
  if (req.url !== '/mcp') return res.writeHead(404).end();
  void handler(req, res);
});
http.listen(0, '127.0.0.1');
await once(http, 'listening');
const addr = http.address();
assert(addr && typeof addr !== 'string');
const url = new URL('http://127.0.0.1:' + addr.port + '/mcp');

try {
  for (const mode of ['auto', 'legacy'] as const) {
    const client = new Client({ name: 'probe', version: '1.0.0' }, {
      versionNegotiation: { mode },
    });
    try {
      await client.connect(new StreamableHTTPClientTransport(url));
      const { tools } = await client.listTools();
      assert.equal(tools[0]?.name, 'ping');
      const result = await client.callTool({ name: 'ping', arguments: {} });
      assert.deepEqual(result.structuredContent, { ok: true });
      console.log('Streamable HTTP discovery and ping passed (' + mode + ')');
    } finally {
      await client.close();
    }
  }
  if (process.argv.includes('--serve')) {
    console.log('Inspector URL: ' + url.href);
    await once(process, 'SIGINT');
  }
} finally {
  http.close();
  http.closeAllConnections();
}

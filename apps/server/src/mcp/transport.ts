import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { Database } from '@twiggy/db';
import type { RequestHandler } from 'express';
import type { readConfig } from '../config.ts';
import { resolveBearer } from '../identity.ts';
import type { Access } from './local.ts';
import { commerceServer } from './tools.ts';

export function mcpRoute(db: Database, config: ReturnType<typeof readConfig>, access: Access): RequestHandler {
  const trusted = new Set([new URL(config.BETTER_AUTH_URL || 'http://' + config.HOST + ':' + config.PORT).origin]);
  for (const origin of config.MCP_ALLOWED_ORIGINS) trusted.add(origin);
  if (!config.BETTER_AUTH_URL) {
    for (const port of [config.PORT, 5173, 6274]) {
      trusted.add('http://localhost:' + port);
      trusted.add('http://127.0.0.1:' + port);
    }
  }

  return async (req, res) => {
    res.set('Cache-Control', 'no-store').vary('Origin');
    const origin = req.get('origin');
    if (origin !== undefined) {
      if (!trusted.has(origin)) return res.status(403).json({ error: 'Untrusted origin' });
      res.set({
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version, MCP-Session-Id, MCP-Method, MCP-Name, Last-Event-ID',
        'Access-Control-Expose-Headers': 'MCP-Protocol-Version, MCP-Session-Id, WWW-Authenticate',
      });
      if (req.method === 'OPTIONS') return res.sendStatus(204);
    }

    // Resolve every request, including discovery. Never use a browser cookie or a global current user.
    const header = req.get('authorization');
    const loopback = ['127.0.0.1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
    const owner = (loopback ? access.resolve(header) : undefined)
      ?? await resolveBearer(db.pool, header);
    if (!owner) {
      res.set('WWW-Authenticate', 'Bearer realm="Twiggy Genie"');
      return res.status(401).json({ error: 'Valid evaluation bearer required' });
    }
    const handler = createMcpHandler(() => commerceServer(db, owner, config.ORDER_STEP_MS));
    await toNodeHandler(handler)(req, res);
  };
}

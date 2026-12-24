import type { Database } from '@twiggy/db';
import { createApi } from './api.ts';
import { createApp } from './app.ts';
import type { readConfig } from './config.ts';
import { localAccess } from './mcp/local.ts';
import { vertexProvider } from './genie/vertex.ts';
import type { Provider } from './genie/model.ts';
import { mcpRoute } from './mcp/transport.ts';

export function createApplication(db: Database, config: ReturnType<typeof readConfig>, webRoot?: string,
  provider: Provider = vertexProvider(process.env)) {
  const access = localAccess();
  async function ready() {
    // A reachable but uninitialized database cannot serve an order.
    const result = await db.pool.query(`SELECT
      EXISTS(SELECT 1 FROM schema_migrations WHERE name='007_bearer_expiry.sql')
      AND EXISTS(SELECT 1 FROM dishes WHERE id='D3000') AS prepared`);
    if (!result.rows[0]?.prepared) throw new Error('Database preparation required');
  }
  return createApp(ready, createApi(db, config, { access, provider }), webRoot, mcpRoute(db, config, access));
}

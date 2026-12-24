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
  return createApp(db.ping, createApi(db, config, { access, provider }), webRoot, mcpRoute(db, config, access));
}

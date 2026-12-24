import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Run the local Inspector without loading the application's database or model configuration.
const local = resolve(process.env.TWIGGY_RESOURCES || '../Resources',
  'Local/inspector/node_modules/@modelcontextprotocol/inspector/clients/launcher/build/index.js');
if (!existsSync(local)) {
  console.error('Install Inspector with npm install --prefix ../Resources/Local/inspector --save-exact @modelcontextprotocol/inspector@2.20.0');
  process.exitCode = 1;
} else {
  // Inspector stores custom HTTP headers in its catalog even with in-memory OAuth secrets.
  const dir = mkdtempSync(join(tmpdir(), 'twiggy-inspector-'));
  const catalog = join(dir, 'servers.json');
  process.env.MCP_CATALOG_PATH = catalog;
  process.env.MCP_INSPECTOR_SECRET_STORE = 'memory';
  // Some Windows signal handlers terminate the process before the exit event.
  function cleanup() {
    try {
      if (existsSync(catalog)) unlinkSync(catalog);
      if (existsSync(dir)) rmdirSync(dir);
    } catch {
      console.warn('Check the temporary Inspector directory for saved headers', dir);
    }
  }
  process.once('SIGINT', cleanup);
  process.once('SIGTERM', cleanup);
  process.once('exit', cleanup);
  process.argv[1] = local;
  await import(pathToFileURL(local).href);
}

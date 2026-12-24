import { resolve } from 'node:path';
import { openDatabase } from '@twiggy/db';
import { createApplication } from './application.ts';
import { startSimulator } from './commerce/simulator.ts';
import { readConfig } from './config.ts';

if (process.argv.includes('--production')) process.env.NODE_ENV = 'production';
const config = readConfig(process.env);
if (config.NODE_ENV === 'production' && config.HOST === '0.0.0.0' && !config.BETTER_AUTH_URL) {
  throw new Error('Set BETTER_AUTH_URL to the browser origin when listening on all interfaces');
}
const database = openDatabase(config.DATABASE_URL);
const production = config.NODE_ENV === 'production';
const app = createApplication(database, config, production ? resolve('apps/web/dist') : undefined);
const stopSimulator = startSimulator(database, config.ORDER_STEP_MS);
const server = app.listen(config.PORT, config.HOST, () => {
  console.log('Twiggy Genie listening on port ' + config.PORT);
});

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  stopSimulator();
  // Drain short requests first. Closing streams triggers their subscription cleanup.
  const drain = setTimeout(() => server.closeAllConnections(), 5000);
  const deadline = setTimeout(() => process.exit(1), 9000);
  server.close(async () => {
    clearTimeout(drain);
    await database.close();
    clearTimeout(deadline);
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

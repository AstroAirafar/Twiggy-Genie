import { resolve } from 'node:path';
import { openDatabase } from '@twiggy/db';
import { createApplication } from './application.ts';
import { startSimulator } from './commerce/simulator.ts';
import { readConfig } from './config.ts';

if (process.argv.includes('--production')) process.env.NODE_ENV = 'production';
const config = readConfig(process.env);
const database = openDatabase(config.DATABASE_URL);
const production = config.NODE_ENV === 'production';
const app = createApplication(database, config, production ? resolve('apps/web/dist') : undefined);
const stopSimulator = startSimulator(database, config.ORDER_STEP_MS);
const server = app.listen(config.PORT, config.HOST, () => {
  console.log('Twiggy Genie listening on port ' + config.PORT);
});

function shutdown() {
  stopSimulator();
  server.closeAllConnections();
  server.close(async () => {
    await database.close();
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

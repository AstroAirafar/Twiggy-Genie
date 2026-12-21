import { resolve } from 'node:path';
import { openDatabase } from '@twiggy/db';
import { createApi } from './api.ts';
import { createApp } from './app.ts';
import { readConfig } from './config.ts';

if (process.argv.includes('--production')) process.env.NODE_ENV = 'production';
const config = readConfig(process.env);
const database = openDatabase(config.DATABASE_URL);
const production = config.NODE_ENV === 'production';
const app = createApp(database.ping, createApi(database, config), production ? resolve('apps/web/dist') : undefined);
const server = app.listen(config.PORT, config.HOST, () => {
  console.log('Twiggy Genie listening on port ' + config.PORT);
});

function shutdown() {
  server.close(async () => {
    await database.close();
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

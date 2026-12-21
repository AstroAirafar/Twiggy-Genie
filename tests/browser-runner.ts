import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readConfig } from '../apps/server/src/config.ts';
import { testDatabase } from './database.ts';

const fixture = testDatabase(readConfig(process.env).DATABASE_URL);
try {
  await fixture.prepare();
  const cli = fileURLToPath(import.meta.resolve('@playwright/test/cli'));
  const result = spawnSync(process.execPath, [cli, 'test', ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: fixture.url },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await fixture.dispose();
}

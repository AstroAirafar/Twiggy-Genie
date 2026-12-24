import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test } from 'node:test';

// Synthetic pathnames only. Check the rules even for files already in the index.
test('Git excludes local secrets and evidence while keeping public files visible', t => {
  if (!existsSync('.git')) return t.skip('Source archive without a Git checkout');
  const privatePaths = [
    ...['pem','key','p12','pfx','jks','keystore','ppk','crt','cer'].map(ext => 'local/client.' + ext),
    'voice.wav', 'guest.mp3', 'export.sql', 'publish-approved.json', 'invite.json', 'private.har',
    '.ssh/private', 'id_rsa', 'keys/id_dsa', 'id_ecdsa', 'id_ecdsa_sk', 'id_ed25519', 'id_ed25519_sk',
    'application_default_credentials.json', 'service-account.json', 'test-service-account-prod.json',
    'service_account_1.json', 'tmp/project_service_account.json', 'credentials.json', 'client_secret_web.json',
    'local/.config/gcloud/configurations/default', '.gcloud/state', 'gcloud/credentials.db',
    'local/db.dump', 'data.backup', 'database.bak', 'db.sql.gz', 'db.sql.zip', 'pgdata/base/1',
    'pg_backups/latest.sql', 'postgres-backups/latest.sql', 'backups/catalog.sql',
    'db-exports/orders.csv', 'database-exports/data.json', 'database/exports/users.csv',
    '.env', 'apps/web/.env.local', '.env.production', 'server.env', '.credentials', 'credentials.local.json',
    '.secrets/application', 'secrets/google.json', '.pgpass', 'pgpass.conf', '.netrc',
    'playwright/.auth/shopper.json', 'auth-state.json', 'storageState.json', 'storage-state-1.json',
    'auth-storage.json', 'session-state.json', 'secrets.local.json', 'local-storage.json',
    'sessionStorage.json', 'session-storage.json', 'localStorage.json', 'cookies.txt', 'cookies.json',
    'eval-output/run.json', 'eval-results/report.csv', 'evals/evidence/conversation.jsonl',
    'evaluation-evidence/usage.json', 'evals/output/metrics.json', 'Reports/Phase7/publish-approved.json',
    'test-results/artifact.webm', 'playwright-report/index.html', 'test-artifacts/trace.json',
    'verification-reports/run.txt', 'screenshots/private.png', 'Screenshots/chat.png',
    'tests/chat.screenshot.png', 'logs/debug.txt', 'apps/server/app.log',
  ];
  const tracked = execFileSync('git', ['ls-files','-z'], { encoding:'utf8' }).split('\0').filter(Boolean);
  const publicPaths = [...tracked, '.env.example', 'package.json', 'package-lock.json', 'tsconfig.json',
    'packages/db/migrations/006_example.sql', 'apps/web/src/cities.json', 'tests/fixtures/cart.json',
    'tests/fixtures/menu.csv', 'apps/server/src/identity.ts', 'evals/session.ts', 'README.md',
    '.github/workflows/ci.yml', 'apps/web/public/meal.png', 'apps/web/public/logo.svg'];
  const ignored = execFileSync('git', ['-c','core.ignoreCase=false','-c','core.excludesFile=',
    'check-ignore','--no-index','-z','--stdin'], {
    input:[...privatePaths,...new Set(publicPaths)].join('\0') + '\0', encoding:'utf8',
  });
  assert.deepEqual(ignored.split('\0').filter(Boolean).sort(), privatePaths.sort());
});

import { databaseUrl, openDatabase } from '@twiggy/db';
import { migrate } from '../packages/db/src/migrate.ts';

async function administer(action?: string) {
  if (!action || !['migrate','prepare','seed','verify'].includes(action)) throw Error('Unknown database command');
  const db = openDatabase(databaseUrl(process.env));
  try {
    // Fail a bad archive before making any schema changes. Migrate alone needs no network.
    const catalog = action === 'migrate' ? undefined : await import('./catalog.ts');
    if (action === 'migrate' || action === 'prepare') console.log('Applied migrations', await migrate(db));
    if (catalog) {
      if (action !== 'verify') await catalog.seedCatalog(db);
      console.log('Database compared with v1 JSON', await catalog.verifyCatalog(db.pool));
    }
  } finally { await db.close(); }
}

administer(process.argv[2]).catch(error => {
  // Never forward driver errors, SQL, credentials, URLs or failed record contents to job logs.
  const message = error instanceof Error ? error.message : '';
  console.error(/^(?:Set a valid DATABASE_URL|Check (?:INSTANCE_CONNECTION_NAME|DB_)|Choose (?:DATABASE_URL|DATASET_PATH)|Cannot (?:read DATASET_PATH|download dataset)|Dataset checksum mismatch|Missing migration files|Migration history mismatch)/.test(message)
    ? message : 'Database command failed. Check connection, permissions, migrations and catalog integrity.');
  process.exitCode = 1;
});

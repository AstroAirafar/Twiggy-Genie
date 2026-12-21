import { openDatabase } from '@twiggy/db';
import { migrate } from '../packages/db/src/migrate.ts';

const action = process.argv[2];
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL before running a database command');
const db = openDatabase(process.env.DATABASE_URL);
try {
  if (action === 'migrate') {
    console.log('Applied migrations', await migrate(db));
  } else if (action === 'seed' || action === 'verify') {
    const { seedCatalog, verifyCatalog } = await import('./catalog.ts');
    console.log('Database compared with v1 JSON', await (action === 'seed' ? seedCatalog(db) : verifyCatalog(db.pool)));
  } else {
    throw new Error('Use migrate, seed or verify');
  }
} finally {
  await db.close();
}

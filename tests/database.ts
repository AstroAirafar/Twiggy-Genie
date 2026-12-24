import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { openDatabase } from '@twiggy/db';
import { migrate } from '../packages/db/src/migrate.ts';
import { seedCatalog } from '../scripts/catalog.ts';

export function testDatabase(connection: string) {
  // CREATE/DROP can wait for a cluster checkpoint when several suites finish together.
  const admin = new Pool({ connectionString:connection, max:1, maxUses:1, statement_timeout:60000 });
  const name = 'twiggy_test_' + randomUUID().replaceAll('-', '');
  const url = new URL(connection);
  url.pathname = '/' + name;
  const db = openDatabase(url.href);
  let created = false;
  return {
    db,
    url: url.href,
    async prepare() {
      await admin.query('CREATE DATABASE ' + name + ' TEMPLATE template0');
      created = true;
      assert.equal((await db.pool.query('SELECT current_database() AS name')).rows[0].name, name);
      assert.equal((await migrate(db)).length, 6);
      await seedCatalog(db);
    },
    async dispose() {
      await db.close();
      try {
        if (created) await admin.query('DROP DATABASE ' + name);
      } finally {
        await admin.end();
      }
    },
  };
}

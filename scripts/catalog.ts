import assert from 'node:assert/strict';
import { transaction, type Connection, type Database } from '@twiggy/db';
import { restaurants, dishes } from './verify-data.ts';

export async function verifyCatalog(db: Connection) {
  const venues = await db.query('SELECT * FROM restaurants ORDER BY id');
  const menu = await db.query('SELECT * FROM dishes ORDER BY id');
  assert.deepEqual(venues.rows, restaurants, 'Restaurant data differs from restaurants.json');
  assert.deepEqual(menu.rows, dishes, 'Dish data differs from dishes.json');
  return { restaurants: venues.rowCount, dishes: menu.rowCount, matched: true };
}

export function seedCatalog(db: Database) {
  return transaction(db.pool, async client => {
    for (const [table, rows] of [['restaurants', restaurants], ['dishes', dishes]] as const) {
      // Only keys from the strict, verified v1 schemas are used as SQL identifiers.
      const updates = Object.keys(rows[0]!).filter(k => k !== 'id')
        .map(key => key + ' = EXCLUDED.' + key).join(', ');
      await client.query(`
        INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1)
        ON CONFLICT (id) DO UPDATE SET ${updates}
        WHERE ${table}.* IS DISTINCT FROM EXCLUDED.*
      `, [JSON.stringify(rows)]);
    }
    return verifyCatalog(client);
  });
}

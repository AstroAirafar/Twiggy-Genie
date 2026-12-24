import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { transaction, type Database } from './index.ts';

export async function migrate(db: Database, directory = join(import.meta.dirname, '../migrations')) {
  const files = readdirSync(directory).filter(f => f.endsWith('.sql')).sort();
  if (files.length < 7 || files.some((f,i) => !f.startsWith(String(i+1).padStart(3,'0') + '_'))) {
    throw new Error('Missing migration files');
  }
  return transaction(db.pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('twiggy.migrate'))");
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const { rows } = await client.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM schema_migrations ORDER BY name',
    );
    if (rows.length > files.length) throw new Error('Missing migration files');
    for (const [i, name] of files.entries()) {
      const sql = readFileSync(join(directory, name), 'utf8').replaceAll('\r\n', '\n');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const previous = rows[i];
      if (previous) {
        if (previous.name !== name || previous.checksum !== checksum) {
          throw new Error('Migration history mismatch at ' + name);
        }
        continue;
      }
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1,$2)', [name, checksum]);
    }
    return files.slice(rows.length);
  });
}

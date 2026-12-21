import { Pool } from 'pg';

export function openDatabase(connectionString: string) {
  const pool = new Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 3000,
    query_timeout: 3000,
  });

  // A lost idle connection must not terminate the HTTP process.
  pool.on('error', () => console.error('PostgreSQL idle connection lost'));

  return {
    async ping() {
      await pool.query('SELECT 1');
    },
    close: () => pool.end(),
  };
}

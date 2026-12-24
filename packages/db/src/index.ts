import { Pool, type PoolClient } from 'pg';

export function databaseUrl(env: NodeJS.ProcessEnv) {
  const instance = env.INSTANCE_CONNECTION_NAME;
  if (!instance) {
    if (!env.DATABASE_URL || !URL.canParse(env.DATABASE_URL) || !/^postgres(ql)?:\/\//.test(env.DATABASE_URL)) {
      throw new Error('Set a valid DATABASE_URL');
    }
    return env.DATABASE_URL;
  }
  if (env.DATABASE_URL) throw new Error('Choose DATABASE_URL or INSTANCE_CONNECTION_NAME');
  if (!/^[a-z0-9-]+:[a-z0-9-]+:[a-z0-9-]+$/.test(instance) ||
      Buffer.byteLength('/tmp/cloudsql-proxy-tmp/' + instance + '/.s.PGSQL.5432') >= 108) {
    throw new Error('Check INSTANCE_CONNECTION_NAME and socket path length');
  }
  const { DB_USER, DB_PASS, DB_NAME } = env;
  if (!DB_USER || !DB_PASS || !DB_NAME || !/^[a-zA-Z0-9_-]+$/.test(DB_NAME)) {
    throw new Error('Check DB_USER, DB_PASS and DB_NAME');
  }
  // pg takes the host query parameter as the Unix socket directory.
  const url = new URL('postgresql://' + encodeURIComponent(DB_USER) + ':' +
    encodeURIComponent(DB_PASS) + '@localhost:5432/' + DB_NAME);
  url.searchParams.set('host', '/cloudsql/' + instance);
  return url.href;
}

export function poolSettings(env: NodeJS.ProcessEnv) {
  function integer(key: string, fallback: number, min = 1) {
    const raw = env[key] ?? String(fallback);
    if (!/^\d+$/.test(raw) || Number(raw)<min || Number(raw)>2147483647) throw new Error('Check ' + key);
    return Number(raw);
  }
  return {
    // Reserve room for two multiplexed LISTEN clients plus regular queries.
    max: integer('DB_POOL_MAX', 5, 4),
    connectionTimeoutMillis: integer('DB_CONNECT_TIMEOUT_MS', 5000),
    statement_timeout: integer('DB_STATEMENT_TIMEOUT_MS', 15000),
  };
}

export function openDatabase(connectionString: string, env: NodeJS.ProcessEnv = process.env) {
  const pool = new Pool({
    connectionString,
    ...poolSettings(env),
  });
  pool.on('error', () => console.error('PostgreSQL idle connection lost'));
  return {
    pool,
    async ping() {
      await pool.query('SELECT 1');
    },
    close: () => pool.end(),
  };
}

export type Database = ReturnType<typeof openDatabase>;
export type Connection = Pool | PoolClient;

export async function transaction<T>(pool: Pool, run: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

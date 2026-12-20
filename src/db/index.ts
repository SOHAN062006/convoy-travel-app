import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  // Reuse the pool across module reloads within a single Node.js process.
  var _postgresPool: Pool | undefined;
}

/**
 * Shared PostgreSQL connection pool using discrete SQL_* environment variables.
 * Connects lazily on first query (no eager startup probe).
 */
export function getPool(): Pool {
  if (!global._postgresPool) {
    const maxConnections = Number.parseInt(process.env['SQL_POOL_MAX'] ?? '20', 10);
    global._postgresPool = new Pool({
      host: process.env['SQL_HOST'],
      port: process.env['SQL_PORT'] ? Number.parseInt(process.env['SQL_PORT'], 10) : undefined,
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      max: Number.isFinite(maxConnections) && maxConnections > 0 ? maxConnections : 20,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
    });

    global._postgresPool.on('error', (err) => {
      console.error(
        JSON.stringify({
          level: 'error',
          timestamp: new Date().toISOString(),
          event: 'pg_pool_idle_client_error',
          message: err.message,
        }),
      );
    });
  }
  return global._postgresPool;
}

export async function closePool(): Promise<void> {
  if (global._postgresPool) {
    const pool = global._postgresPool;
    global._postgresPool = undefined;
    await pool.end();
  }
}

export const pool = getPool();
export const db = drizzle(pool, { schema });

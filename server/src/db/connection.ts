import { Pool, PoolConfig } from 'pg';

/**
 * Single shared Postgres pool.
 * Production (Render) provides DATABASE_URL; local dev can keep using DB_HOST/DB_NAME/...
 * DB_SSL=true enables TLS (needed for external connection strings; Render's internal URL doesn't need it).
 */
function buildConfig(): PoolConfig {
  const common: PoolConfig = {
    max: parseInt(process.env.DB_POOL_MAX || '20', 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: parseInt(process.env.DB_CONNECT_TIMEOUT_MS || '5000', 10),
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  };
  if (process.env.DATABASE_URL) return { ...common, connectionString: process.env.DATABASE_URL };
  return {
    ...common,
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432', 10),
    database: process.env.DB_NAME || 'outfit_matcher',
    user: process.env.DB_USER || process.env.USER,
    password: process.env.DB_PASSWORD || '',
  };
}

const pool = new Pool(buildConfig());

export default pool;

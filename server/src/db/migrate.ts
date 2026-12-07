/**
 * Minimal SQL migration runner.
 *
 *   npm run migrate        (compiled: node dist/db/migrate.js)
 *   npm run migrate:dev    (ts-node)
 *
 * Applies server/migrations/*.sql in filename order, each in its own transaction, recording applied
 * files in schema_migrations. Files are written to be idempotent anyway (IF NOT EXISTS), so re-running
 * against a DB whose tables were created ad hoc by older code is safe.
 * A Postgres advisory lock prevents two instances (e.g. two Render deploys) migrating concurrently.
 */
import fs from 'fs';
import path from 'path';
import { config } from 'dotenv';

config();

const MIGRATIONS_DIR = path.resolve(__dirname, '..', '..', 'migrations');
const LOCK_KEY = 727_001; // arbitrary constant for pg_advisory_lock

export async function runMigrations(log: (msg: string) => void = console.log): Promise<string[]> {
  // Imported lazily so dotenv is loaded before the pool reads env vars.
  const { default: pool } = await import('./connection');
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    const done = new Set((await client.query('SELECT id FROM schema_migrations')).rows.map(r => r.id as string));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      log(`[migrate] applying ${file}`);
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [file]);
        await client.query('COMMIT');
        applied.push(file);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`[migrate] ${file} failed: ${(err as Error).message}`);
      }
    }
    log(applied.length ? `[migrate] applied ${applied.length} migration(s)` : '[migrate] up to date');
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => undefined);
    client.release();
  }
}

if (require.main === module) {
  runMigrations()
    .then(async () => {
      const { default: pool } = await import('./connection');
      await pool.end();
    })
    .catch(err => {
      console.error(err.message);
      process.exit(1);
    });
}

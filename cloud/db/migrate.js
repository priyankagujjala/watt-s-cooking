import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { createLogger } from '../src/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

/**
 * Run all unapplied .sql files in cloud/db/migrations in sorted order.
 */
export async function runMigrations(pool, log = createLogger('migrate')) {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const appliedRes = await client.query('SELECT version FROM schema_migrations');
    const applied = new Set(appliedRes.rows.map((r) => r.version));

    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    let count = 0;
    for (const file of files) {
      if (applied.has(file)) {
        log.info('Migration already applied', { version: file });
        continue;
      }
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING',
          [file],
        );
        await client.query('COMMIT');
        count += 1;
        log.info('Applied migration', { version: file });
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
    return count;
  } finally {
    client.release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const cfg = loadConfig();
  const log = createLogger('migrate');
  const pool = createPool(cfg.db);
  runMigrations(pool, log)
    .then((n) => {
      log.info('Migrations complete', { newlyApplied: n });
      return pool.end();
    })
    .catch((err) => {
      log.error('Migration failed', { error: err });
      pool.end().finally(() => process.exit(1));
    });
}

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool } from './index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

async function loadEnvIfNeeded(): Promise<void> {
  if (process.env.DATABASE_MIGRATION_URL) return;
  try {
    const envPath = resolve(__dirname, '../../../.env');
    const raw = await readFile(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx === -1) continue;
      const k = trimmed.slice(0, idx).trim();
      const v = trimmed.slice(idx + 1).trim();
      if (!process.env[k]) process.env[k] = v;
    }
  } catch {
    // ignore if .env missing
  }
}

async function main(): Promise<void> {
  await loadEnvIfNeeded();
  const url = process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL;
  const pool = createPool(url);
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const migrationsDir = resolve(__dirname, '../migrations');
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();

    for (const file of files) {
      const existing = await pool.query('SELECT 1 FROM schema_migrations WHERE version = $1', [file]);
      if (existing.rowCount && existing.rowCount > 0) {
        console.log(`Migration ${file} already applied.`);
        continue;
      }
      const sql = await readFile(join(migrationsDir, file), 'utf8');
      console.log(`Applying migration ${file}...`);
      await pool.query(sql);
      await pool.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
      console.log(`Applied ${file}.`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});

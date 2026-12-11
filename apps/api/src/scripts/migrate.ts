import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

/**
 * Minimal forward-only migration runner. Applies migrations/*.sql in filename order, each in its own
 * transaction, and records them in schema_migrations. Never edit an applied migration: add a new file.
 */
export async function migrate(databaseUrl: string, log: (m: string) => void = console.log): Promise<string[]> {
  const dir = path.resolve(__dirname, '../../migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    // Serialize concurrent runners (e.g. several API containers starting at once).
    await client.query(`SELECT pg_advisory_lock(hashtextextended('pulsewallet-migrations', 0))`);
    const { rows } = await client.query(`SELECT name FROM schema_migrations`);
    const done = new Set(rows.map((r) => r.name));
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(`INSERT INTO schema_migrations (name) VALUES ($1)`, [file]);
        await client.query('COMMIT');
        applied.push(file);
        log(`applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }
    if (!applied.length) log('database is up to date');
  } finally {
    await client.query(`SELECT pg_advisory_unlock(hashtextextended('pulsewallet-migrations', 0))`).catch(() => undefined);
    await client.end();
  }
  return applied;
}

if (require.main === module) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  migrate(url).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

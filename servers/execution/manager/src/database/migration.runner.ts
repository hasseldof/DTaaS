import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';

const CREATE_MIGRATIONS_TABLE = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

export interface MigrationPool {
  connect(): Promise<PoolClient>;
}

function listSqlFiles(migrationsDir: string): string[] {
  if (!existsSync(migrationsDir)) {
    return [];
  }
  return readdirSync(migrationsDir)
    .filter((entry) => entry.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));
}

async function applyMigrationFile(
  client: PoolClient,
  migrationsDir: string,
  filename: string,
): Promise<void> {
  const sql = readFileSync(path.join(migrationsDir, filename), 'utf8');
  await client.query('BEGIN');
  try {
    await client.query(sql);
    await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [
      filename,
    ]);
    await client.query('COMMIT');
  } catch (error: unknown) {
    await client.query('ROLLBACK');
    throw error;
  }
}

export async function runMigrations(
  pool: Pick<Pool, 'connect'> | MigrationPool,
  migrationsDir: string,
  advisoryLockKey: number,
): Promise<string[]> {
  const files = listSqlFiles(migrationsDir);
  const client = await pool.connect();
  const appliedNow: string[] = [];

  try {
    await client.query('SELECT pg_advisory_lock($1)', [advisoryLockKey]);
    try {
      await client.query(CREATE_MIGRATIONS_TABLE);
      const existing = await client.query<{ version: string }>(
        'SELECT version FROM schema_migrations',
      );
      const applied = new Set(existing.rows.map((row) => row.version));

      for (const file of files) {
        if (applied.has(file)) continue;
        await applyMigrationFile(client, migrationsDir, file);
        appliedNow.push(file);
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [advisoryLockKey]);
    }
  } finally {
    client.release();
  }

  return appliedNow;
}

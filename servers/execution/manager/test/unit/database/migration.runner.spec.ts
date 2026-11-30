import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PoolClient } from 'pg';
import {
  runMigrations,
  type MigrationPool,
} from '../../../src/database/migration.runner.js';

interface RecordedQuery {
  readonly sql: string;
  readonly params?: unknown[];
}

function createFakePgPool(options?: {
  applied?: string[];
  failOnSqlSubstring?: string;
}) {
  const queries: RecordedQuery[] = [];
  const appliedVersions = new Set(options?.applied ?? []);
  let released = false;

  const client = {
    async query(sql: string, params?: unknown[]) {
      queries.push({ sql: sql.trim(), params });
      if (
        options?.failOnSqlSubstring &&
        sql.includes(options.failOnSqlSubstring)
      ) {
        throw new Error('SQL syntax error');
      }
      if (sql.includes('SELECT version FROM schema_migrations')) {
        return { rows: [...appliedVersions].map((version) => ({ version })) };
      }
      if (sql.includes('INSERT INTO schema_migrations')) {
        appliedVersions.add(String(params?.[0]));
      }
      return { rows: [] };
    },
    release() {
      released = true;
    },
  } as unknown as PoolClient;

  const pool: MigrationPool = {
    async connect() {
      return client;
    },
  };

  return {
    pool,
    queries,
    isReleased: () => released,
  };
}

describe('runMigrations', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'execms-mig-'));
    writeFileSync(
      path.join(dir, '001_init.sql'),
      'CREATE TABLE t1 (id INT);',
      'utf8',
    );
    writeFileSync(
      path.join(dir, '002_idx.sql'),
      'CREATE INDEX i1 ON t1(id);',
      'utf8',
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('acquires advisory lock, applies pending SQL files in order, and skips already applied ones', async () => {
    const fake = createFakePgPool({ applied: ['001_init.sql'] });

    const applied = await runMigrations(fake.pool, dir, 4004001);

    expect(applied).toEqual(['002_idx.sql']);
    expect(fake.isReleased()).toBe(true);
    expect(fake.queries.map((q) => q.sql)).toEqual([
      'SELECT pg_advisory_lock($1)',
      expect.stringContaining('CREATE TABLE IF NOT EXISTS schema_migrations'),
      'SELECT version FROM schema_migrations',
      'BEGIN',
      'CREATE INDEX i1 ON t1(id);',
      'INSERT INTO schema_migrations (version) VALUES ($1)',
      'COMMIT',
      'SELECT pg_advisory_unlock($1)',
    ]);
  });

  it('rolls back transaction and still unlocks advisory lock and releases client on failure', async () => {
    const fake = createFakePgPool({ failOnSqlSubstring: 'CREATE INDEX' });

    await expect(runMigrations(fake.pool, dir, 4004001)).rejects.toThrow(
      'SQL syntax error',
    );
    expect(fake.isReleased()).toBe(true);
    const sqls = fake.queries.map((q) => q.sql);
    expect(sqls).toContain('ROLLBACK');
    expect(sqls).toContain('SELECT pg_advisory_unlock($1)');
  });
});

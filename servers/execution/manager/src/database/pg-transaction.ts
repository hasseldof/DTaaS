import type { Pool, PoolClient } from 'pg';
import {
  DatabaseLockTimeoutError,
  DatabaseNotConfiguredError,
} from './database.errors.js';

export type PgQueryable = Pool | PoolClient;

export interface PgBossDbClient {
  executeSql(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[] }>;
}

export function requirePgPool(pool: Pool | undefined, label: string): Pool {
  if (!pool) {
    throw new DatabaseNotConfiguredError(label);
  }
  return pool;
}

export function asPgBossDb(client: PoolClient): PgBossDbClient {
  return {
    executeSql: async (text: string, values?: unknown[]) => {
      const res = await client.query(text, values);
      return { rows: res.rows as Record<string, unknown>[] };
    },
  };
}

function isPgLockTimeoutError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === '55P03'
  );
}

export async function runInPgTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error: unknown) {
    await client.query('ROLLBACK').catch(() => {});
    if (isPgLockTimeoutError(error)) {
      throw new DatabaseLockTimeoutError();
    }
    throw error;
  } finally {
    client.release();
  }
}

export function isPgUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === '23505'
  );
}

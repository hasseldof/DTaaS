import { describe, expect, it, jest } from '@jest/globals';
import type { Pool, PoolClient } from 'pg';
import {
  DatabaseLockTimeoutError,
  DatabaseNotConfiguredError,
} from '../../../src/database/database.errors.js';
import {
  requirePgPool,
  runInPgTransaction,
} from '../../../src/database/pg-transaction.js';

describe('pg-transaction helpers', () => {
  it('throws DatabaseNotConfiguredError when pool is undefined', () => {
    expect(() => requirePgPool(undefined, 'Executions')).toThrow(
      DatabaseNotConfiguredError,
    );
  });

  it('wraps PostgreSQL SQLSTATE 55P03 in DatabaseLockTimeoutError after rolling back and releasing client', async () => {
    const queries: string[] = [];
    const release = jest.fn();
    const client = {
      query: jest.fn(async (sql: string) => {
        queries.push(sql);
        return { rows: [] };
      }),
      release,
    } as unknown as PoolClient;
    const pool = {
      connect: jest.fn(async () => client),
    } as unknown as Pool;

    await expect(
      runInPgTransaction(pool, async () => {
        throw Object.assign(new Error('lock timeout'), { code: '55P03' });
      }),
    ).rejects.toBeInstanceOf(DatabaseLockTimeoutError);

    expect(queries).toEqual(['BEGIN', 'ROLLBACK']);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

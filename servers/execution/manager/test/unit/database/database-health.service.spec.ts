import { describe, expect, it } from '@jest/globals';
import type { Pool } from 'pg';
import DatabaseHealthService from '../../../src/database/database-health.service.js';

function fakePool(shouldSucceed: boolean): Pool {
  return {
    query: async () => {
      if (!shouldSucceed) {
        throw new Error('connection refused');
      }
      return { rows: [{ '?column?': 1 }] };
    },
  } as unknown as Pool;
}

describe('DatabaseHealthService', () => {
  it('pings all three pools and reports per-context status without throwing', async () => {
    const svc = new DatabaseHealthService(
      fakePool(true),
      fakePool(false),
      undefined,
    );

    await expect(svc.checkAll()).resolves.toEqual({
      executions: true,
      credentials: false,
      providers: false,
    });
  });
});

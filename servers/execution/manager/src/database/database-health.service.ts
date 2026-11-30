import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Pool } from 'pg';
import {
  type ContextDbName,
  CREDENTIALS_PG_POOL,
  EXECUTIONS_PG_POOL,
  type IDatabaseHealthChecker,
  PROVIDERS_PG_POOL,
} from './database.tokens.js';

async function pingPool(pool?: Pool): Promise<boolean> {
  if (pool === undefined) return false;
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

@Injectable()
export default class DatabaseHealthService implements IDatabaseHealthChecker {
  constructor(
    @Optional()
    @Inject(EXECUTIONS_PG_POOL)
    private readonly executionsPool?: Pool,
    @Optional()
    @Inject(CREDENTIALS_PG_POOL)
    private readonly credentialsPool?: Pool,
    @Optional()
    @Inject(PROVIDERS_PG_POOL)
    private readonly providersPool?: Pool,
  ) {}

  async checkAll(): Promise<Record<ContextDbName, boolean>> {
    const [executions, credentials, providers] = await Promise.all([
      pingPool(this.executionsPool),
      pingPool(this.credentialsPool),
      pingPool(this.providersPool),
    ]);
    return { executions, credentials, providers };
  }
}

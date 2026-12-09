import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Pool } from 'pg';
import { CREDENTIALS_PG_POOL } from '../../database/database.tokens.js';
import {
  type PgQueryable,
  requirePgPool,
} from '../../database/pg-transaction.js';
import type { ExecutionGrantRecord } from '../credentials.types.js';
import type { IExecutionGrantReadRepository } from '../interfaces/credential-read-repository.interface.js';
import {
  formatIsoTimestamp,
  type GrantBindingRow,
  type GrantRow,
  mapGrantBindingRow,
} from './pg-credential.mapper.js';

export async function queryActiveBindingCount(
  db: PgQueryable,
  credentialId: string,
): Promise<number> {
  const res = await db.query<{ cnt: number }>(
    `
    SELECT COUNT(*)::int AS cnt
    FROM execution_grant_binding b
    JOIN execution_grant g ON g.execution_id = b.execution_id
    WHERE b.credential_metadata_id = $1 AND g.revoked_at IS NULL
    `,
    [credentialId],
  );
  return res.rows[0]?.cnt ?? 0;
}

@Injectable()
export default class PgExecutionGrantReadRepository implements IExecutionGrantReadRepository {
  constructor(
    @Optional() @Inject(CREDENTIALS_PG_POOL) private readonly pool?: Pool,
  ) {}

  private requirePool(): Pool {
    return requirePgPool(this.pool, 'Credentials');
  }

  async findByExecutionId(
    executionId: string,
  ): Promise<ExecutionGrantRecord | undefined> {
    const pool = this.requirePool();
    const grantRes = await pool.query<GrantRow>(
      `SELECT execution_id, created_at, revoked_at FROM execution_grant WHERE execution_id = $1`,
      [executionId],
    );
    const row = grantRes.rows[0];
    if (!row) return undefined;

    const bindingsRes = await pool.query<GrantBindingRow>(
      `
      SELECT execution_id, binding_key, credential_metadata_id, domain
      FROM execution_grant_binding
      WHERE execution_id = $1
      ORDER BY binding_key ASC
      `,
      [executionId],
    );

    return {
      executionId: row.execution_id,
      createdAt: formatIsoTimestamp(row.created_at),
      revokedAt: row.revoked_at ? formatIsoTimestamp(row.revoked_at) : null,
      bindings: bindingsRes.rows.map(mapGrantBindingRow),
    };
  }

  countActiveBindings(credentialId: string): Promise<number> {
    return queryActiveBindingCount(this.requirePool(), credentialId);
  }

  async findOrphanedIds(olderThan: Date): Promise<string[]> {
    const res = await this.requirePool().query<{ execution_id: string }>(
      `
      SELECT execution_id
      FROM execution_grant
      WHERE revoked_at IS NULL AND created_at <= $1
      ORDER BY created_at ASC
      LIMIT 100
      `,
      [olderThan],
    );
    return res.rows.map((row) => row.execution_id);
  }
}

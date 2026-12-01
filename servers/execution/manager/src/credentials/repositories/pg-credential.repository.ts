import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { OwnerType, ReadScopeFilter } from '../../auth/index.js';
import { AppError } from '../../common/errors/app.error.js';
import { generateUuidV7 } from '../../common/utils/uuidv7.js';
import { CREDENTIALS_PG_POOL } from '../../database/database.tokens.js';
import type {
  ConfiguredCredentialEntry,
  ExecutionGrantBindingRecord,
  ExecutionGrantRecord,
  StoredCredentialMetadata,
} from '../credentials.types.js';
import type {
  CredentialListScope,
  CredentialPurgeTarget,
  ICredentialRepository,
  ICredentialTx,
  InsertCredentialMetadataInput,
  SyncConfiguredResult,
} from '../interfaces/credential-repository.interface.js';
import {
  type CredentialMetadataRow,
  formatIsoTimestamp,
  type GrantBindingRow,
  type GrantRow,
  mapCredentialRow,
  mapGrantBindingRow,
} from './pg-credential.mappers.js';

const CREDENTIAL_COLUMNS = `
  credential_metadata_id, name, owner_type, owner_id, domain, payload_kind,
  host, secret_ref, secret_version, managed_by, created_at, rotated_at,
  deleting_at, deleted_at, purged_at
`;

function createTxAdapter(client: PoolClient): ICredentialTx {
  return {
    query: <T extends Record<string, unknown>>(
      text: string,
      values?: readonly unknown[],
    ) => client.query<T>(text, values as unknown[]),
    executeSql: async (text: string, values?: unknown[]) => {
      const res = await client.query(text, values);
      return { rows: res.rows as Record<string, unknown>[] };
    },
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === '23505'
  );
}

@Injectable()
export default class PgCredentialRepository implements ICredentialRepository {
  constructor(
    @Optional() @Inject(CREDENTIALS_PG_POOL) private readonly pool?: Pool,
  ) {}

  private requirePool(): Pool {
    if (!this.pool) {
      throw new AppError(
        'service_unavailable',
        'Credentials database pool is not configured',
      );
    }
    return this.pool;
  }

  private getRunner(tx: ICredentialTx | null): {
    query<T extends Record<string, unknown>>(
      text: string,
      values?: readonly unknown[],
    ): Promise<{ rows: T[]; rowCount: number | null }>;
  } {
    if (tx !== null) return tx;
    const pool = this.requirePool();
    return {
      query: <T extends Record<string, unknown>>(
        text: string,
        values?: readonly unknown[],
      ) => pool.query<T>(text, values as unknown[]),
    };
  }

  async withTransaction<T>(fn: (tx: ICredentialTx) => Promise<T>): Promise<T> {
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      const result = await fn(createTxAdapter(client));
      await client.query('COMMIT');
      return result;
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async findMetadataById(
    tx: ICredentialTx | null,
    id: string,
    lock?: 'for_update' | 'for_share',
  ): Promise<StoredCredentialMetadata | undefined> {
    const lockClause =
      lock === 'for_update'
        ? ' FOR UPDATE'
        : lock === 'for_share'
          ? ' FOR SHARE'
          : '';
    const sql = `SELECT ${CREDENTIAL_COLUMNS} FROM credential_metadata WHERE credential_metadata_id = $1 AND deleted_at IS NULL${lockClause}`;
    const res = await this.getRunner(tx).query<CredentialMetadataRow>(sql, [
      id,
    ]);
    return res.rows[0] ? mapCredentialRow(res.rows[0]) : undefined;
  }

  async findActiveByName(
    tx: ICredentialTx | null,
    ownerType: OwnerType,
    ownerId: string | null,
    name: string,
  ): Promise<StoredCredentialMetadata | undefined> {
    const sql = `
      SELECT ${CREDENTIAL_COLUMNS}
      FROM credential_metadata
      WHERE owner_type = $1
        AND COALESCE(owner_id, '') = COALESCE($2, '')
        AND name = $3
        AND deleted_at IS NULL
    `;
    const res = await this.getRunner(tx).query<CredentialMetadataRow>(sql, [
      ownerType,
      ownerId,
      name,
    ]);
    return res.rows[0] ? mapCredentialRow(res.rows[0]) : undefined;
  }

  async listActive(
    filter: ReadScopeFilter,
    scope: CredentialListScope,
  ): Promise<StoredCredentialMetadata[]> {
    let whereClause: string;
    let params: unknown[];

    if (scope === 'me' || !filter.includePlatform) {
      if (scope === 'platform' && !filter.includePlatform) {
        return [];
      }
      whereClause = `owner_type = 'user' AND owner_id = $1`;
      params = [filter.userId];
    } else if (scope === 'platform') {
      whereClause = `owner_type = 'platform' AND domain <> 'compute_provider'`;
      params = [];
    } else {
      whereClause = `(owner_type = 'user' AND owner_id = $1) OR (owner_type = 'platform' AND domain <> 'compute_provider')`;
      params = [filter.userId];
    }

    const res = await this.requirePool().query<CredentialMetadataRow>(
      `SELECT ${CREDENTIAL_COLUMNS} FROM credential_metadata WHERE (${whereClause}) AND deleted_at IS NULL ORDER BY created_at DESC`,
      params,
    );
    return res.rows.map(mapCredentialRow);
  }

  async insertMetadata(
    tx: ICredentialTx,
    entry: InsertCredentialMetadataInput,
  ): Promise<StoredCredentialMetadata> {
    try {
      const res = await tx.query<CredentialMetadataRow>(
        `
        INSERT INTO credential_metadata (
          credential_metadata_id, name, owner_type, owner_id, domain,
          payload_kind, host, secret_ref, secret_version, managed_by, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING ${CREDENTIAL_COLUMNS}
        `,
        [
          entry.id,
          entry.name,
          entry.ownerType,
          entry.ownerId,
          entry.domain,
          entry.payloadKind,
          entry.host,
          entry.secretRef,
          entry.secretVersion,
          entry.managedBy,
          entry.createdAt,
        ],
      );
      return mapCredentialRow(res.rows[0]);
    } catch (error: unknown) {
      if (isUniqueViolation(error)) {
        throw new AppError(
          'conflict',
          `Credential "${entry.name}" already exists in this scope`,
        );
      }
      throw error;
    }
  }

  async syncConfigured(
    tx: ICredentialTx,
    entries: readonly ConfiguredCredentialEntry[],
    now: Date,
  ): Promise<SyncConfiguredResult> {
    for (const entry of entries) {
      const existing = await this.findActiveByName(
        tx,
        'platform',
        null,
        entry.name,
      );
      if (existing) {
        await tx.query(
          `
          UPDATE credential_metadata
          SET domain = $2, payload_kind = $3, host = $4, secret_ref = $5,
              managed_by = 'config', rotated_at = $6
          WHERE credential_metadata_id = $1
          `,
          [
            existing.id,
            entry.domain,
            entry.payloadKind,
            entry.host,
            entry.secretRef,
            now,
          ],
        );
      } else {
        await this.insertMetadata(tx, {
          id: generateUuidV7(now.getTime()),
          name: entry.name,
          ownerType: 'platform',
          ownerId: null,
          domain: entry.domain,
          payloadKind: entry.payloadKind,
          host: entry.host,
          secretRef: entry.secretRef,
          secretVersion: null,
          managedBy: 'config',
          createdAt: now,
        });
      }
    }

    const activeNames = entries.map((e) => e.name);
    const removedRes = await tx.query<{
      credential_metadata_id: string;
      domain: string;
    }>(
      `
      UPDATE credential_metadata
      SET deleted_at = $1, deleting_at = NULL
      WHERE owner_type = 'platform'
        AND managed_by = 'config'
        AND deleted_at IS NULL
        AND NOT (name = ANY($2::text[]))
      RETURNING credential_metadata_id, domain
      `,
      [now, activeNames],
    );

    return {
      removedComputeProviderIds: removedRes.rows
        .filter((row) => row.domain === 'compute_provider')
        .map((row) => row.credential_metadata_id),
    };
  }

  async updateRotation(
    tx: ICredentialTx | null,
    id: string,
    version: number | null,
    rotatedAt: Date,
  ): Promise<StoredCredentialMetadata> {
    const res = await this.getRunner(tx).query<CredentialMetadataRow>(
      `
      UPDATE credential_metadata
      SET secret_version = $2, rotated_at = $3
      WHERE credential_metadata_id = $1 AND deleted_at IS NULL
      RETURNING ${CREDENTIAL_COLUMNS}
      `,
      [id, version, rotatedAt],
    );
    return mapCredentialRow(res.rows[0]);
  }

  async markDeleting(
    tx: ICredentialTx,
    id: string,
    ttlSec: number,
  ): Promise<Date | null> {
    const res = await tx.query<{ deleting_at: Date }>(
      `
      UPDATE credential_metadata
      SET deleting_at = date_trunc('milliseconds', clock_timestamp())
      WHERE credential_metadata_id = $1
        AND deleted_at IS NULL
        AND (
          deleting_at IS NULL
          OR deleting_at < date_trunc('milliseconds', clock_timestamp()) - make_interval(secs => $2)
        )
      RETURNING deleting_at
      `,
      [id, ttlSec],
    );
    return res.rows[0]?.deleting_at ?? null;
  }

  async clearDeleting(
    tx: ICredentialTx,
    id: string,
    expectedDeletingAt: Date,
  ): Promise<boolean> {
    const res = await tx.query(
      `
      UPDATE credential_metadata
      SET deleting_at = NULL
      WHERE credential_metadata_id = $1 AND deleting_at = $2
      `,
      [id, expectedDeletingAt],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async softDelete(
    tx: ICredentialTx,
    id: string,
    expectedDeletingAt: Date,
    deletedAt: Date,
  ): Promise<boolean> {
    const res = await tx.query(
      `
      UPDATE credential_metadata
      SET deleted_at = $3, deleting_at = NULL
      WHERE credential_metadata_id = $1
        AND deleting_at = $2
        AND deleted_at IS NULL
      `,
      [id, expectedDeletingAt, deletedAt],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async findPurgeTarget(
    id: string,
  ): Promise<CredentialPurgeTarget | undefined> {
    const res = await this.requirePool().query<{
      secret_ref: string;
      purged_at: Date | null;
    }>(
      `SELECT secret_ref, purged_at FROM credential_metadata WHERE credential_metadata_id = $1`,
      [id],
    );
    const row = res.rows[0];
    if (!row) return undefined;
    return {
      secretRef: row.secret_ref,
      purgedAt: row.purged_at ? formatIsoTimestamp(row.purged_at) : null,
    };
  }

  async markPurged(id: string, purgedAt: Date): Promise<void> {
    await this.requirePool().query(
      `UPDATE credential_metadata SET purged_at = $2 WHERE credential_metadata_id = $1`,
      [id, purgedAt],
    );
  }

  async lockActiveForShareOrdered(
    tx: ICredentialTx,
    ids: readonly string[],
  ): Promise<StoredCredentialMetadata[]> {
    if (ids.length === 0) return [];
    const res = await tx.query<CredentialMetadataRow>(
      `
      SELECT ${CREDENTIAL_COLUMNS}
      FROM credential_metadata
      WHERE credential_metadata_id = ANY($1::uuid[])
        AND deleted_at IS NULL
        AND deleting_at IS NULL
      ORDER BY credential_metadata_id ASC
      FOR SHARE
      `,
      [ids],
    );
    return res.rows.map(mapCredentialRow);
  }

  async insertGrant(
    tx: ICredentialTx,
    executionId: string,
    createdAt: Date,
    bindings: readonly ExecutionGrantBindingRecord[],
  ): Promise<void> {
    await tx.query(
      `INSERT INTO execution_grant (execution_id, created_at) VALUES ($1, $2)`,
      [executionId, createdAt],
    );
    for (const binding of bindings) {
      await tx.query(
        `
        INSERT INTO execution_grant_binding (
          execution_id, binding_key, credential_metadata_id, domain
        ) VALUES ($1, $2, $3, $4)
        `,
        [
          executionId,
          binding.bindingKey,
          binding.credentialMetadataId,
          binding.domain,
        ],
      );
    }
  }

  async findGrant(
    tx: ICredentialTx | null,
    executionId: string,
  ): Promise<ExecutionGrantRecord | undefined> {
    const grantRes = await this.getRunner(tx).query<GrantRow>(
      `SELECT execution_id, created_at, revoked_at FROM execution_grant WHERE execution_id = $1`,
      [executionId],
    );
    const row = grantRes.rows[0];
    if (!row) return undefined;

    const bindingsRes = await this.getRunner(tx).query<GrantBindingRow>(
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

  async revokeGrant(
    tx: ICredentialTx | null,
    executionId: string,
    revokedAt: Date,
  ): Promise<void> {
    await this.getRunner(tx).query(
      `
      UPDATE execution_grant
      SET revoked_at = COALESCE(revoked_at, $2)
      WHERE execution_id = $1
      `,
      [executionId, revokedAt],
    );
  }

  async countActiveBindings(
    tx: ICredentialTx,
    credentialId: string,
  ): Promise<number> {
    const res = await tx.query<{ cnt: number }>(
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

  async findOrphanedGrantIds(olderThan: Date): Promise<string[]> {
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

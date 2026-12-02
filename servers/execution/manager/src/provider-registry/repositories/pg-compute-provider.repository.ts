import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Pool } from 'pg';
import type { OwnerType, ReadScopeFilter } from '../../auth/index.js';
import { AppError } from '../../common/errors/app.error.js';
import { generateUuidV7 } from '../../common/utils/uuidv7.js';
import { PROVIDERS_PG_POOL } from '../../database/database.tokens.js';
import type {
  IComputeProviderRepository,
  InsertComputeProviderInput,
  ProviderListScope,
  SyncComputeProviderInput,
} from '../interfaces/compute-provider-repository.interface.js';
import type {
  ComputeProviderPatch,
  ComputeProviderRecord,
} from '../provider-registry.types.js';
import {
  type ComputeProviderRow,
  mapComputeProviderRow,
} from './pg-compute-provider.mappers.js';

const PROVIDER_COLUMNS = `
  compute_provider_id, name, display_name, owner_type, owner_id,
  provider_kind, os, arch, is_continuous_supported, max_job_duration_sec,
  priority, capabilities, config, credential_metadata_id, managed_by,
  status, deleting_at, created_at, updated_at
`;

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === '23505'
  );
}

@Injectable()
export default class PgComputeProviderRepository implements IComputeProviderRepository {
  constructor(
    @Optional() @Inject(PROVIDERS_PG_POOL) private readonly pool?: Pool,
  ) {}

  private requirePool(): Pool {
    if (!this.pool) {
      throw new AppError(
        'service_unavailable',
        'Providers database pool is not configured',
      );
    }
    return this.pool;
  }

  async findById(id: string): Promise<ComputeProviderRecord | undefined> {
    const res = await this.requirePool().query<ComputeProviderRow>(
      `SELECT ${PROVIDER_COLUMNS} FROM compute_provider WHERE compute_provider_id = $1`,
      [id],
    );
    return res.rows[0] ? mapComputeProviderRow(res.rows[0]) : undefined;
  }

  async findByName(
    ownerType: OwnerType,
    ownerId: string | null,
    name: string,
  ): Promise<ComputeProviderRecord | undefined> {
    const res = await this.requirePool().query<ComputeProviderRow>(
      `
      SELECT ${PROVIDER_COLUMNS}
      FROM compute_provider
      WHERE owner_type = $1
        AND COALESCE(owner_id, '') = COALESCE($2, '')
        AND name = $3
      `,
      [ownerType, ownerId, name],
    );
    return res.rows[0] ? mapComputeProviderRow(res.rows[0]) : undefined;
  }

  async list(
    filter: ReadScopeFilter,
    scope: ProviderListScope,
  ): Promise<ComputeProviderRecord[]> {
    let where: string;
    let params: unknown[];

    if (scope === 'me' || !filter.includePlatform) {
      if (scope === 'platform' && !filter.includePlatform) {
        return [];
      }
      where = `owner_type = 'user' AND owner_id = $1`;
      params = [filter.userId];
    } else if (scope === 'platform') {
      where = `owner_type = 'platform'`;
      params = [];
    } else {
      where = `(owner_type = 'user' AND owner_id = $1) OR owner_type = 'platform'`;
      params = [filter.userId];
    }

    const res = await this.requirePool().query<ComputeProviderRow>(
      `SELECT ${PROVIDER_COLUMNS} FROM compute_provider WHERE ${where} ORDER BY created_at DESC`,
      params,
    );
    return res.rows.map(mapComputeProviderRow);
  }

  async listConfigured(): Promise<ComputeProviderRecord[]> {
    const res = await this.requirePool().query<ComputeProviderRow>(
      `
      SELECT ${PROVIDER_COLUMNS}
      FROM compute_provider
      WHERE owner_type = 'platform' AND managed_by = 'config'
      `,
    );
    return res.rows.map(mapComputeProviderRow);
  }

  async existsByCredentialId(credentialMetadataId: string): Promise<boolean> {
    const res = await this.requirePool().query<{ exists: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM compute_provider WHERE credential_metadata_id = $1) AS exists`,
      [credentialMetadataId],
    );
    return Boolean(res.rows[0]?.exists);
  }

  async insert(
    entry: InsertComputeProviderInput,
  ): Promise<ComputeProviderRecord> {
    try {
      const res = await this.requirePool().query<ComputeProviderRow>(
        `
        INSERT INTO compute_provider (
          compute_provider_id, name, display_name, owner_type, owner_id,
          provider_kind, os, arch, is_continuous_supported, max_job_duration_sec,
          priority, capabilities, config, credential_metadata_id, managed_by,
          status, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
        RETURNING ${PROVIDER_COLUMNS}
        `,
        [
          entry.id,
          entry.name,
          entry.displayName,
          entry.ownerType,
          entry.ownerId,
          entry.providerKind,
          entry.os,
          entry.arch,
          entry.isContinuousSupported,
          entry.maxJobDurationSec,
          entry.priority,
          JSON.stringify(entry.capabilities),
          JSON.stringify(entry.config),
          entry.credentialMetadataId,
          entry.managedBy,
          entry.status,
          entry.createdAt,
          entry.updatedAt,
        ],
      );
      return mapComputeProviderRow(res.rows[0]);
    } catch (error: unknown) {
      if (isUniqueViolation(error)) {
        throw new AppError(
          'conflict',
          `Compute provider "${entry.name}" already exists in this scope`,
        );
      }
      throw error;
    }
  }

  async syncConfigured(
    entries: readonly SyncComputeProviderInput[],
    now: Date,
    protectedIds: readonly string[] = [],
  ): Promise<void> {
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      for (const entry of entries) {
        const existing = await client.query<{ compute_provider_id: string }>(
          `
          SELECT compute_provider_id
          FROM compute_provider
          WHERE owner_type = 'platform' AND owner_id IS NULL AND name = $1
          `,
          [entry.name],
        );
        if (existing.rows[0]) {
          await client.query(
            `
            UPDATE compute_provider
            SET display_name = $2, provider_kind = $3, os = $4, arch = $5,
                is_continuous_supported = $6, max_job_duration_sec = $7,
                priority = $8, capabilities = $9, config = $10,
                credential_metadata_id = $11, managed_by = 'config',
                status = 'ready', updated_at = $12
            WHERE compute_provider_id = $1
            `,
            [
              existing.rows[0].compute_provider_id,
              entry.displayName,
              entry.providerKind,
              entry.os,
              entry.arch,
              entry.isContinuousSupported,
              entry.maxJobDurationSec,
              entry.priority,
              JSON.stringify(entry.capabilities),
              JSON.stringify(entry.config),
              entry.credentialMetadataId,
              now,
            ],
          );
        } else {
          await client.query(
            `
            INSERT INTO compute_provider (
              compute_provider_id, name, display_name, owner_type, owner_id,
              provider_kind, os, arch, is_continuous_supported, max_job_duration_sec,
              priority, capabilities, config, credential_metadata_id, managed_by,
              status, created_at, updated_at
            ) VALUES ($1,$2,$3,'platform',NULL,$4,$5,$6,$7,$8,$9,$10,$11,$12,'config','ready',$13,$14)
            `,
            [
              generateUuidV7(now.getTime()),
              entry.name,
              entry.displayName,
              entry.providerKind,
              entry.os,
              entry.arch,
              entry.isContinuousSupported,
              entry.maxJobDurationSec,
              entry.priority,
              JSON.stringify(entry.capabilities),
              JSON.stringify(entry.config),
              entry.credentialMetadataId,
              now,
              now,
            ],
          );
        }
      }

      const activeNames = entries.map((e) => e.name);
      if (protectedIds.length > 0) {
        await client.query(
          `
          UPDATE compute_provider
          SET status = 'disabled', updated_at = $3
          WHERE owner_type = 'platform'
            AND managed_by = 'config'
            AND NOT (name = ANY($1::text[]))
            AND compute_provider_id = ANY($2::uuid[])
          `,
          [activeNames, protectedIds, now],
        );
      }
      await client.query(
        `
        DELETE FROM compute_provider
        WHERE owner_type = 'platform'
          AND managed_by = 'config'
          AND NOT (name = ANY($1::text[]))
          AND NOT (compute_provider_id = ANY($2::uuid[]))
        `,
        [activeNames, protectedIds],
      );
      await client.query('COMMIT');
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async update(
    id: string,
    patch: ComputeProviderPatch,
    updatedAt: Date,
  ): Promise<ComputeProviderRecord> {
    const current = await this.findById(id);
    if (!current) {
      throw new AppError('not_found', 'Compute provider was not found');
    }
    const res = await this.requirePool().query<ComputeProviderRow>(
      `
      UPDATE compute_provider
      SET display_name = $2,
          os = $3,
          arch = $4,
          is_continuous_supported = $5,
          max_job_duration_sec = $6,
          priority = $7,
          capabilities = $8,
          config = $9,
          credential_metadata_id = $10,
          status = $11,
          updated_at = $12
      WHERE compute_provider_id = $1
      RETURNING ${PROVIDER_COLUMNS}
      `,
      [
        id,
        patch.displayName ?? current.displayName,
        patch.os ?? current.os,
        patch.arch ?? current.arch,
        patch.isContinuousSupported ?? current.isContinuousSupported,
        patch.maxJobDurationSec ?? current.maxJobDurationSec,
        patch.priority ?? current.priority,
        JSON.stringify(patch.capabilities ?? current.capabilities),
        JSON.stringify(patch.config ?? current.config),
        patch.credentialMetadataId === undefined
          ? current.credentialMetadataId
          : patch.credentialMetadataId,
        patch.status ?? current.status,
        updatedAt,
      ],
    );
    return mapComputeProviderRow(res.rows[0]);
  }

  async markDeleting(id: string, ttlSec: number): Promise<Date | null> {
    const res = await this.requirePool().query<{ deleting_at: Date }>(
      `
      UPDATE compute_provider
      SET deleting_at = date_trunc('milliseconds', clock_timestamp())
      WHERE compute_provider_id = $1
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

  async clearDeleting(id: string, expectedDeletingAt: Date): Promise<boolean> {
    const res = await this.requirePool().query(
      `
      UPDATE compute_provider
      SET deleting_at = NULL
      WHERE compute_provider_id = $1 AND deleting_at = $2
      `,
      [id, expectedDeletingAt],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async disableByCredentialIds(
    credentialMetadataIds: readonly string[],
    updatedAt: Date,
  ): Promise<number> {
    if (credentialMetadataIds.length === 0) return 0;
    const res = await this.requirePool().query(
      `
      UPDATE compute_provider
      SET status = 'disabled', updated_at = $2
      WHERE credential_metadata_id = ANY($1::uuid[]) AND status <> 'disabled'
      `,
      [credentialMetadataIds, updatedAt],
    );
    return res.rowCount ?? 0;
  }

  async deleteById(id: string, expectedDeletingAt?: Date): Promise<boolean> {
    const res = expectedDeletingAt
      ? await this.requirePool().query(
          `
          DELETE FROM compute_provider
          WHERE compute_provider_id = $1 AND deleting_at = $2
          `,
          [id, expectedDeletingAt],
        )
      : await this.requirePool().query(
          `DELETE FROM compute_provider WHERE compute_provider_id = $1`,
          [id],
        );
    return (res.rowCount ?? 0) > 0;
  }
}

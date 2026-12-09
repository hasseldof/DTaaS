import type { PoolClient } from 'pg';
import { generateUuidV7 } from '../../common/utils/uuidv7.js';
import { isPgUniqueViolation } from '../../database/pg-transaction.js';
import {
  CredentialAlreadyExistsError,
  CredentialNotFoundError,
} from '../credentials.errors.js';
import type {
  ConfiguredCredentialEntry,
  StoredCredentialMetadata,
} from '../credentials.types.js';
import type {
  DeletionReservationResult,
  ICredentialTxRepository,
  InsertCredentialMetadataInput,
  SyncConfiguredResult,
} from '../interfaces/credential-unit-of-work.interface.js';
import {
  CREDENTIAL_COLUMNS,
  queryActiveCredentialByName,
  queryCredentialById,
} from './pg-credential-read.repository.js';
import {
  type CredentialMetadataRow,
  mapCredentialRow,
} from './pg-credential.mapper.js';

async function insertCredential(
  client: PoolClient,
  entry: InsertCredentialMetadataInput,
): Promise<StoredCredentialMetadata> {
  try {
    const res = await client.query<CredentialMetadataRow>(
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
    if (isPgUniqueViolation(error)) {
      throw new CredentialAlreadyExistsError(entry.name);
    }
    throw error;
  }
}

export function createPgCredentialTx(
  client: PoolClient,
): ICredentialTxRepository {
  return {
    findById: (id) => queryCredentialById(client, id),

    findActiveByName: (ownerType, ownerId, name) =>
      queryActiveCredentialByName(client, ownerType, ownerId, name),

    create: (entry) => insertCredential(client, entry),

    async syncConfigured(
      entries: readonly ConfiguredCredentialEntry[],
      now: Date,
    ): Promise<SyncConfiguredResult> {
      for (const entry of entries) {
        const existing = await queryActiveCredentialByName(
          client,
          'platform',
          null,
          entry.name,
        );
        if (existing) {
          await client.query(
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
          await insertCredential(client, {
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
      const removedRes = await client.query<{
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
    },

    async updateRotation(
      id: string,
      version: number | null,
      rotatedAt: Date,
    ): Promise<StoredCredentialMetadata> {
      const res = await client.query<CredentialMetadataRow>(
        `
        UPDATE credential_metadata
        SET secret_version = $2, rotated_at = $3
        WHERE credential_metadata_id = $1 AND deleted_at IS NULL
        RETURNING ${CREDENTIAL_COLUMNS}
        `,
        [id, version, rotatedAt],
      );
      if (!res.rows[0]) {
        throw new CredentialNotFoundError();
      }
      return mapCredentialRow(res.rows[0]);
    },

    async acquireDeletionReservation(
      id: string,
      ttlSec: number,
    ): Promise<DeletionReservationResult> {
      const res = await client.query<{ deleting_at: Date }>(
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
      if (res.rows[0]) {
        return { status: 'reserved', marker: res.rows[0].deleting_at };
      }

      const existsRes = await client.query<{ exists: boolean }>(
        `
        SELECT EXISTS(
          SELECT 1 FROM credential_metadata
          WHERE credential_metadata_id = $1 AND deleted_at IS NULL
        ) AS exists
        `,
        [id],
      );
      return existsRes.rows[0]?.exists
        ? { status: 'already_deleting' }
        : { status: 'not_found' };
    },

    async clearDeletionReservation(
      id: string,
      expectedMarker: Date,
    ): Promise<boolean> {
      const res = await client.query(
        `
        UPDATE credential_metadata
        SET deleting_at = NULL
        WHERE credential_metadata_id = $1 AND deleting_at = $2
        `,
        [id, expectedMarker],
      );
      return (res.rowCount ?? 0) > 0;
    },

    async softDelete(
      id: string,
      expectedMarker: Date,
      deletedAt: Date,
    ): Promise<boolean> {
      const res = await client.query(
        `
        UPDATE credential_metadata
        SET deleted_at = $3, deleting_at = NULL
        WHERE credential_metadata_id = $1
          AND deleting_at = $2
          AND deleted_at IS NULL
        `,
        [id, expectedMarker, deletedAt],
      );
      return (res.rowCount ?? 0) > 0;
    },

    async markPurged(id: string, purgedAt: Date): Promise<void> {
      await client.query(
        `UPDATE credential_metadata SET purged_at = $2 WHERE credential_metadata_id = $1`,
        [id, purgedAt],
      );
    },

    async ensureActiveForBinding(ids: readonly string[]): Promise<boolean> {
      const uniqueIds = [...new Set(ids)];
      if (uniqueIds.length === 0) return true;
      const res = await client.query<{
        credential_metadata_id: string;
      }>(
        `
        SELECT credential_metadata_id
        FROM credential_metadata
        WHERE credential_metadata_id = ANY($1::uuid[])
          AND deleted_at IS NULL
          AND deleting_at IS NULL
        ORDER BY credential_metadata_id ASC
        FOR SHARE
        `,
        [uniqueIds],
      );
      return res.rows.length === uniqueIds.length;
    },
  };
}

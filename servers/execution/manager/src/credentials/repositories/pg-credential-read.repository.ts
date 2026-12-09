import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Pool } from 'pg';
import type { OwnerType, ReadScopeFilter } from '../../auth/index.js';
import { CREDENTIALS_PG_POOL } from '../../database/database.tokens.js';
import {
  type PgQueryable,
  requirePgPool,
} from '../../database/pg-transaction.js';
import type { StoredCredentialMetadata } from '../credentials.types.js';
import type {
  CredentialListScope,
  CredentialPurgeTarget,
  ICredentialReadRepository,
} from '../interfaces/credential-read-repository.interface.js';
import {
  type CredentialMetadataRow,
  formatIsoTimestamp,
  mapCredentialRow,
} from './pg-credential.mapper.js';

export const CREDENTIAL_COLUMNS = `
  credential_metadata_id, name, owner_type, owner_id, domain, payload_kind,
  host, secret_ref, secret_version, managed_by, created_at, rotated_at,
  deleting_at, deleted_at, purged_at
`;

export async function queryCredentialById(
  db: PgQueryable,
  id: string,
): Promise<StoredCredentialMetadata | undefined> {
  const res = await db.query<CredentialMetadataRow>(
    `SELECT ${CREDENTIAL_COLUMNS} FROM credential_metadata WHERE credential_metadata_id = $1 AND deleted_at IS NULL`,
    [id],
  );
  return res.rows[0] ? mapCredentialRow(res.rows[0]) : undefined;
}

export async function queryActiveCredentialByName(
  db: PgQueryable,
  ownerType: OwnerType,
  ownerId: string | null,
  name: string,
): Promise<StoredCredentialMetadata | undefined> {
  const res = await db.query<CredentialMetadataRow>(
    `
    SELECT ${CREDENTIAL_COLUMNS}
    FROM credential_metadata
    WHERE owner_type = $1
      AND COALESCE(owner_id, '') = COALESCE($2, '')
      AND name = $3
      AND deleted_at IS NULL
    `,
    [ownerType, ownerId, name],
  );
  return res.rows[0] ? mapCredentialRow(res.rows[0]) : undefined;
}

@Injectable()
export default class PgCredentialReadRepository implements ICredentialReadRepository {
  constructor(
    @Optional() @Inject(CREDENTIALS_PG_POOL) private readonly pool?: Pool,
  ) {}

  private requirePool(): Pool {
    return requirePgPool(this.pool, 'Credentials');
  }

  findById(id: string): Promise<StoredCredentialMetadata | undefined> {
    return queryCredentialById(this.requirePool(), id);
  }

  findActiveByName(
    ownerType: OwnerType,
    ownerId: string | null,
    name: string,
  ): Promise<StoredCredentialMetadata | undefined> {
    return queryActiveCredentialByName(
      this.requirePool(),
      ownerType,
      ownerId,
      name,
    );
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
}

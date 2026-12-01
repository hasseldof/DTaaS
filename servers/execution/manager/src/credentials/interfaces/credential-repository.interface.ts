import type { OwnerType, ReadScopeFilter } from '../../auth/index.js';
import type {
  ConfiguredCredentialEntry,
  CredentialDomain,
  ExecutionGrantBindingRecord,
  ExecutionGrantRecord,
  ManagedBy,
  SecretPayloadKind,
  StoredCredentialMetadata,
} from '../credentials.types.js';

export interface ICredentialTx {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: T[]; rowCount: number | null }>;
  executeSql(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[] }>;
}

export interface InsertCredentialMetadataInput {
  readonly id: string;
  readonly name: string;
  readonly ownerType: OwnerType;
  readonly ownerId: string | null;
  readonly domain: CredentialDomain;
  readonly payloadKind: SecretPayloadKind;
  readonly host: string | null;
  readonly secretRef: string;
  readonly secretVersion: number | null;
  readonly managedBy: ManagedBy;
  readonly createdAt: Date;
}

export interface SyncConfiguredResult {
  readonly removedComputeProviderIds: readonly string[];
}

export interface CredentialPurgeTarget {
  readonly secretRef: string;
  readonly purgedAt: string | null;
}

export type CredentialListScope = 'me' | 'platform' | 'all';

export interface ICredentialRepository {
  withTransaction<T>(fn: (tx: ICredentialTx) => Promise<T>): Promise<T>;

  findMetadataById(
    tx: ICredentialTx | null,
    id: string,
    lock?: 'for_update' | 'for_share',
  ): Promise<StoredCredentialMetadata | undefined>;

  findActiveByName(
    tx: ICredentialTx | null,
    ownerType: OwnerType,
    ownerId: string | null,
    name: string,
  ): Promise<StoredCredentialMetadata | undefined>;

  listActive(
    filter: ReadScopeFilter,
    scope: CredentialListScope,
  ): Promise<StoredCredentialMetadata[]>;

  insertMetadata(
    tx: ICredentialTx,
    entry: InsertCredentialMetadataInput,
  ): Promise<StoredCredentialMetadata>;

  syncConfigured(
    tx: ICredentialTx,
    entries: readonly ConfiguredCredentialEntry[],
    now: Date,
  ): Promise<SyncConfiguredResult>;

  updateRotation(
    tx: ICredentialTx | null,
    id: string,
    version: number | null,
    rotatedAt: Date,
  ): Promise<StoredCredentialMetadata>;

  markDeleting(
    tx: ICredentialTx,
    id: string,
    ttlSec: number,
  ): Promise<Date | null>;

  clearDeleting(
    tx: ICredentialTx,
    id: string,
    expectedDeletingAt: Date,
  ): Promise<boolean>;

  softDelete(
    tx: ICredentialTx,
    id: string,
    expectedDeletingAt: Date,
    deletedAt: Date,
  ): Promise<boolean>;

  findPurgeTarget(id: string): Promise<CredentialPurgeTarget | undefined>;

  markPurged(id: string, purgedAt: Date): Promise<void>;

  lockActiveForShareOrdered(
    tx: ICredentialTx,
    ids: readonly string[],
  ): Promise<StoredCredentialMetadata[]>;

  insertGrant(
    tx: ICredentialTx,
    executionId: string,
    createdAt: Date,
    bindings: readonly ExecutionGrantBindingRecord[],
  ): Promise<void>;

  findGrant(
    tx: ICredentialTx | null,
    executionId: string,
  ): Promise<ExecutionGrantRecord | undefined>;

  revokeGrant(
    tx: ICredentialTx | null,
    executionId: string,
    revokedAt: Date,
  ): Promise<void>;

  countActiveBindings(tx: ICredentialTx, credentialId: string): Promise<number>;

  findOrphanedGrantIds(olderThan: Date): Promise<string[]>;
}

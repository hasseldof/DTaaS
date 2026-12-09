import type { OwnerType } from '../../auth/index.js';
import type {
  ConfiguredCredentialEntry,
  CredentialDomain,
  ExecutionGrantBindingRecord,
  ManagedBy,
  SecretPayloadKind,
  StoredCredentialMetadata,
} from '../credentials.types.js';
import type { ICredentialPurgeOutbox } from './credential-purge-queue.interface.js';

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

export type DeletionReservationResult =
  | { readonly status: 'reserved'; readonly marker: Date }
  | { readonly status: 'not_found' }
  | { readonly status: 'already_deleting' };

export interface ICredentialTxRepository {
  findById(id: string): Promise<StoredCredentialMetadata | undefined>;

  findActiveByName(
    ownerType: OwnerType,
    ownerId: string | null,
    name: string,
  ): Promise<StoredCredentialMetadata | undefined>;

  create(
    entry: InsertCredentialMetadataInput,
  ): Promise<StoredCredentialMetadata>;

  syncConfigured(
    entries: readonly ConfiguredCredentialEntry[],
    now: Date,
  ): Promise<SyncConfiguredResult>;

  updateRotation(
    id: string,
    version: number | null,
    rotatedAt: Date,
  ): Promise<StoredCredentialMetadata>;

  acquireDeletionReservation(
    id: string,
    ttlSec: number,
  ): Promise<DeletionReservationResult>;

  clearDeletionReservation(id: string, expectedMarker: Date): Promise<boolean>;

  softDelete(
    id: string,
    expectedMarker: Date,
    deletedAt: Date,
  ): Promise<boolean>;

  markPurged(id: string, purgedAt: Date): Promise<void>;

  /** Verifies all referenced credentials are active and protected from concurrent deletion within this transaction. */
  ensureActiveForBinding(ids: readonly string[]): Promise<boolean>;
}

export interface IExecutionGrantTxRepository {
  create(
    executionId: string,
    createdAt: Date,
    bindings: readonly ExecutionGrantBindingRecord[],
  ): Promise<void>;

  revoke(executionId: string, revokedAt: Date): Promise<void>;

  countActiveBindings(credentialId: string): Promise<number>;
}

export interface ICredentialTransaction {
  readonly credentials: ICredentialTxRepository;
  readonly grants: IExecutionGrantTxRepository;
  readonly purgeOutbox: ICredentialPurgeOutbox;
}

export interface ICredentialUnitOfWork {
  run<T>(work: (tx: ICredentialTransaction) => Promise<T>): Promise<T>;
}

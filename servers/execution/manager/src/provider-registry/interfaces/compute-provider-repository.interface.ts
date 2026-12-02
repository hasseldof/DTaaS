import type { OwnerType, ReadScopeFilter } from '../../auth/index.js';
import type {
  ComputeProviderPatch,
  ComputeProviderRecord,
  ProviderCapabilitiesMeta,
  ProviderConfig,
  ProviderKind,
  ProviderManagedBy,
  ProviderStatus,
} from '../provider-registry.types.js';

export type ProviderListScope = 'me' | 'platform' | 'all';

export interface InsertComputeProviderInput {
  readonly id: string;
  readonly name: string;
  readonly displayName: string;
  readonly ownerType: OwnerType;
  readonly ownerId: string | null;
  readonly providerKind: ProviderKind;
  readonly os: string;
  readonly arch: string;
  readonly isContinuousSupported: boolean;
  readonly maxJobDurationSec: number;
  readonly priority: number;
  readonly capabilities: ProviderCapabilitiesMeta;
  readonly config: ProviderConfig;
  readonly credentialMetadataId: string | null;
  readonly managedBy: ProviderManagedBy;
  readonly status: ProviderStatus;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface SyncComputeProviderInput {
  readonly name: string;
  readonly displayName: string;
  readonly providerKind: ProviderKind;
  readonly os: string;
  readonly arch: string;
  readonly isContinuousSupported: boolean;
  readonly maxJobDurationSec: number;
  readonly priority: number;
  readonly capabilities: ProviderCapabilitiesMeta;
  readonly config: ProviderConfig;
  readonly credentialMetadataId: string | null;
}

export interface IComputeProviderRepository {
  findById(id: string): Promise<ComputeProviderRecord | undefined>;
  findByName(
    ownerType: OwnerType,
    ownerId: string | null,
    name: string,
  ): Promise<ComputeProviderRecord | undefined>;
  list(
    filter: ReadScopeFilter,
    scope: ProviderListScope,
  ): Promise<ComputeProviderRecord[]>;
  listConfigured(): Promise<ComputeProviderRecord[]>;
  existsByCredentialId(credentialMetadataId: string): Promise<boolean>;
  insert(entry: InsertComputeProviderInput): Promise<ComputeProviderRecord>;
  syncConfigured(
    entries: readonly SyncComputeProviderInput[],
    now: Date,
    protectedIds?: readonly string[],
  ): Promise<void>;
  update(
    id: string,
    patch: ComputeProviderPatch,
    updatedAt: Date,
  ): Promise<ComputeProviderRecord>;
  markDeleting(id: string, ttlSec: number): Promise<Date | null>;
  clearDeleting(id: string, expectedDeletingAt: Date): Promise<boolean>;
  disableByCredentialIds(
    credentialMetadataIds: readonly string[],
    updatedAt: Date,
  ): Promise<number>;
  deleteById(id: string, expectedDeletingAt?: Date): Promise<boolean>;
}

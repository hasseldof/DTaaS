import type { OwnerType, ReadScopeFilter } from '../../auth/index.js';
import type {
  ExecutionGrantRecord,
  StoredCredentialMetadata,
} from '../credentials.types.js';

export type CredentialListScope = 'me' | 'platform' | 'all';

export interface CredentialPurgeTarget {
  readonly secretRef: string;
  readonly purgedAt: string | null;
}

export interface ICredentialReadRepository {
  findById(id: string): Promise<StoredCredentialMetadata | undefined>;

  findActiveByName(
    ownerType: OwnerType,
    ownerId: string | null,
    name: string,
  ): Promise<StoredCredentialMetadata | undefined>;

  listActive(
    filter: ReadScopeFilter,
    scope: CredentialListScope,
  ): Promise<StoredCredentialMetadata[]>;

  findPurgeTarget(id: string): Promise<CredentialPurgeTarget | undefined>;
}

export interface IExecutionGrantReadRepository {
  findByExecutionId(
    executionId: string,
  ): Promise<ExecutionGrantRecord | undefined>;

  countActiveBindings(credentialId: string): Promise<number>;

  findOrphanedIds(olderThan: Date): Promise<string[]>;
}

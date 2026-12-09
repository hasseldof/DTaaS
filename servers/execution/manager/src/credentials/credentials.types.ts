import type { OwnerType } from '../auth/index.js';

export type CredentialDomain =
  | 'compute_provider'
  | 'container_registry'
  | 'asset_store'
  | 'external_service'
  | 'physical_twin';

export type SecretPayload =
  | { readonly kind: 'token'; readonly token: string }
  | {
      readonly kind: 'basic';
      readonly username: string;
      readonly password: string;
    }
  | {
      readonly kind: 'key_pair';
      readonly accessKey: string;
      readonly secretKey: string;
    }
  | {
      readonly kind: 'tls_client_cert';
      readonly ca?: string;
      readonly cert: string;
      readonly key: string;
    };

export type SecretPayloadKind = SecretPayload['kind'];
export type ManagedBy = 'api' | 'config';

export interface StoredSecret {
  readonly payload: SecretPayload;
  readonly version?: number;
}

export interface ManagedWriteResult {
  readonly secretRef: string;
  readonly version?: number;
}

export interface RotateResult {
  readonly version?: number;
}

export interface CredentialMetadata {
  readonly id: string;
  readonly name: string;
  readonly ownerType: OwnerType;
  readonly ownerId: string | null;
  readonly domain: CredentialDomain;
  readonly payloadKind: SecretPayloadKind;
  readonly host: string | null;
  readonly secretVersion: number | null;
  readonly managedBy: ManagedBy;
  readonly createdAt: string;
  readonly rotatedAt: string | null;
}

export interface StoredCredentialMetadata extends CredentialMetadata {
  readonly secretRef: string;
  readonly deletingAt: string | null;
  readonly deletedAt: string | null;
  readonly purgedAt: string | null;
}

export function toPublicCredentialMetadata(
  stored: StoredCredentialMetadata,
): CredentialMetadata {
  return {
    id: stored.id,
    name: stored.name,
    ownerType: stored.ownerType,
    ownerId: stored.ownerId,
    domain: stored.domain,
    payloadKind: stored.payloadKind,
    host: stored.host,
    secretVersion: stored.secretVersion,
    managedBy: stored.managedBy,
    createdAt: stored.createdAt,
    rotatedAt: stored.rotatedAt,
  };
}

export interface ExecutionGrantBindingRecord {
  readonly executionId: string;
  readonly bindingKey: string;
  readonly credentialMetadataId: string;
  readonly domain: CredentialDomain;
}

export interface ExecutionGrantRecord {
  readonly executionId: string;
  readonly createdAt: string;
  readonly revokedAt: string | null;
  readonly bindings: readonly ExecutionGrantBindingRecord[];
}

export interface ExecutionGrantSummary {
  readonly executionId: string;
  readonly bindingKeys: readonly string[];
}

export type ResolvedSecrets = Readonly<Record<string, SecretPayload>>;

export interface DeleteCredentialResult {
  readonly id: string;
  readonly deletedAt: string;
  readonly purgeState: 'queued';
}

export type CredentialScope =
  | { readonly ownerType: 'user'; readonly ownerId: string }
  | { readonly ownerType: 'platform'; readonly ownerId: null };

export interface CreateGrantProviderInput {
  readonly computeProviderId: string;
  readonly ownerType: OwnerType;
  readonly ownerId: string | null;
  readonly credentialMetadataId: string | null;
}

export interface ConfiguredCredentialEntry {
  readonly name: string;
  readonly ownerType: 'platform';
  readonly domain: CredentialDomain;
  readonly payloadKind: SecretPayloadKind;
  readonly host: string | null;
  readonly secretRef: string;
}

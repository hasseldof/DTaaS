import type { OwnerType } from '../../auth/index.js';
import type {
  CredentialDomain,
  CredentialMetadata,
  ExecutionGrantBindingRecord,
  ManagedBy,
  SecretPayloadKind,
  StoredCredentialMetadata,
} from '../credentials.types.js';

export interface CredentialMetadataRow extends Record<string, unknown> {
  readonly credential_metadata_id: string;
  readonly name: string;
  readonly owner_type: OwnerType;
  readonly owner_id: string | null;
  readonly domain: CredentialDomain;
  readonly payload_kind: SecretPayloadKind;
  readonly host: string | null;
  readonly secret_ref: string;
  readonly secret_version: number | null;
  readonly managed_by: ManagedBy;
  readonly created_at: Date | string;
  readonly rotated_at: Date | string | null;
  readonly deleting_at: Date | string | null;
  readonly deleted_at: Date | string | null;
  readonly purged_at: Date | string | null;
}

export interface GrantBindingRow extends Record<string, unknown> {
  readonly execution_id: string;
  readonly binding_key: string;
  readonly credential_metadata_id: string;
  readonly domain: CredentialDomain;
}

export interface GrantRow extends Record<string, unknown> {
  readonly execution_id: string;
  readonly created_at: Date | string;
  readonly revoked_at: Date | string | null;
}

function toIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function toOptionalIso(value: Date | string | null): string | null {
  return value === null ? null : toIso(value);
}

export function mapCredentialRow(
  row: CredentialMetadataRow,
): StoredCredentialMetadata {
  return {
    id: row.credential_metadata_id,
    name: row.name,
    ownerType: row.owner_type,
    ownerId: row.owner_id,
    domain: row.domain,
    payloadKind: row.payload_kind,
    host: row.host,
    secretRef: row.secret_ref,
    secretVersion: row.secret_version,
    managedBy: row.managed_by,
    createdAt: toIso(row.created_at),
    rotatedAt: toOptionalIso(row.rotated_at),
    deletingAt: toOptionalIso(row.deleting_at),
    deletedAt: toOptionalIso(row.deleted_at),
    purgedAt: toOptionalIso(row.purged_at),
  };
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

export function mapGrantBindingRow(
  row: GrantBindingRow,
): ExecutionGrantBindingRecord {
  return {
    executionId: row.execution_id,
    bindingKey: row.binding_key,
    credentialMetadataId: row.credential_metadata_id,
    domain: row.domain,
  };
}

export function formatIsoTimestamp(value: Date | string): string {
  return toIso(value);
}

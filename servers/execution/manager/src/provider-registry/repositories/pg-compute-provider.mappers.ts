import type { OwnerType } from '../../auth/index.js';
import type {
  ComputeProviderRecord,
  ProviderCapabilitiesMeta,
  ProviderConfig,
  ProviderKind,
  ProviderManagedBy,
  ProviderStatus,
} from '../provider-registry.types.js';

export interface ComputeProviderRow extends Record<string, unknown> {
  readonly compute_provider_id: string;
  readonly name: string;
  readonly display_name: string;
  readonly owner_type: OwnerType;
  readonly owner_id: string | null;
  readonly provider_kind: ProviderKind;
  readonly os: string;
  readonly arch: string;
  readonly is_continuous_supported: boolean;
  readonly max_job_duration_sec: number;
  readonly priority: number;
  readonly capabilities: ProviderCapabilitiesMeta;
  readonly config: ProviderConfig;
  readonly credential_metadata_id: string | null;
  readonly managed_by: ProviderManagedBy;
  readonly status: ProviderStatus;
  readonly deleting_at: Date | string | null;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

export function mapComputeProviderRow(
  row: ComputeProviderRow,
): ComputeProviderRecord {
  return {
    id: row.compute_provider_id,
    name: row.name,
    displayName: row.display_name,
    ownerType: row.owner_type,
    ownerId: row.owner_id,
    providerKind: row.provider_kind,
    os: row.os,
    arch: row.arch,
    isContinuousSupported: row.is_continuous_supported,
    maxJobDurationSec: row.max_job_duration_sec,
    priority: row.priority,
    capabilities: row.capabilities ?? {},
    config: row.config,
    credentialMetadataId: row.credential_metadata_id,
    managedBy: row.managed_by,
    status: row.status,
    deletingAt: row.deleting_at ? toIso(row.deleting_at) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

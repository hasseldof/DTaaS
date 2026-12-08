import type { OwnerType } from '../auth/index.js';

export type ProviderKind = 'docker' | 'gitlab';
export type ProviderStatus = 'ready' | 'disabled';
export type ProviderManagedBy = 'api' | 'config';

export interface DockerProviderConfig {
  readonly url: string;
  readonly defaultUser?: string;
}

export interface GitLabProviderConfig {
  readonly url: string;
  readonly project: string;
  readonly branch?: string;
  readonly runnerTag?: string;
}

export type ProviderConfig = DockerProviderConfig | GitLabProviderConfig;

export interface ProviderDefaultLimits {
  readonly cpuCores?: number;
  readonly memoryMb?: number;
  readonly pidsLimit?: number;
}

export interface ProviderCapabilitiesMeta {
  readonly gpuCount?: number;
  readonly defaultLimits?: ProviderDefaultLimits;
  readonly maxCpuCores?: number;
  readonly maxMemoryMb?: number;
  readonly maxPidsLimit?: number;
}

export interface ComputeProviderRecord {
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
  readonly deletingAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ComputeProviderSnapshot {
  readonly computeProviderId: string;
  readonly name: string;
  readonly providerKind: ProviderKind;
  readonly maxJobDurationSec: number;
  readonly config: ProviderConfig;
  readonly capabilities: ProviderCapabilitiesMeta;
}

export interface ComputeProviderPatch {
  readonly displayName?: string;
  readonly os?: string;
  readonly arch?: string;
  readonly isContinuousSupported?: boolean;
  readonly maxJobDurationSec?: number;
  readonly priority?: number;
  readonly capabilities?: ProviderCapabilitiesMeta;
  readonly config?: ProviderConfig;
  readonly credentialMetadataId?: string | null;
  readonly status?: ProviderStatus;
}

export interface ConfiguredComputeProviderEntry {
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
  readonly credentialName?: string;
}

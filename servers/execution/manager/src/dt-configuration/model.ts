export type ConfigScope = 'user' | 'platform';

export interface CredentialRef {
  readonly scope: ConfigScope;
  readonly name: string;
}

export type ComputeProviderPin =
  | {
      readonly kind: 'name';
      readonly scope: ConfigScope;
      readonly name: string;
    }
  | { readonly kind: 'id'; readonly computeProviderId: string };

export interface GitStoreLocator {
  readonly kind: 'git';
  readonly uri: string;
  readonly ref?: string;
  readonly subpath?: string;
}

export interface InlineStoreLocator {
  readonly kind: 'inline';
  readonly files: Readonly<Record<string, string>>;
}

export interface S3StoreLocator {
  readonly kind: 's3';
  readonly uri: string;
}

export interface HttpStoreLocator {
  readonly kind: 'http';
  readonly uri: string;
}

export type StagedArtifactSource = GitStoreLocator | InlineStoreLocator;
export type LinkedAssetSource =
  GitStoreLocator | S3StoreLocator | HttpStoreLocator;
export type AssetType = 'dt' | 'model' | 'function' | 'tool' | 'data';

export interface StagedArtifact {
  readonly name: string;
  readonly assetType: AssetType;
  readonly source: StagedArtifactSource;
  readonly mountPath: string;
  readonly credentialRef?: CredentialRef;
}

export type RuntimeConnectionOrigin =
  'linked_data' | 'external_service' | 'physical_twin';

export interface RuntimeConnection {
  readonly alias: string;
  readonly origin: RuntimeConnectionOrigin;
  readonly kind: string;
  readonly endpoint: string;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly credentialRef?: CredentialRef;
}

export interface ResourceLimits {
  readonly cpuCores?: number;
  readonly memoryMb?: number;
  readonly pidsLimit?: number;
  readonly gpuCount?: number;
}

export interface ExecutionTimeouts {
  readonly stagingTimeoutSec: number;
  readonly maxRuntimeSec: number;
  readonly saveTimeoutSec: number;
  readonly terminateTimeoutSec: number;
}

export interface GitLabOptions {
  readonly dtName: string;
  readonly ref?: string;
  readonly runnerTag?: string;
}

export type RequestedPlatform = 'DOCKER' | 'GITLAB_CI' | 'ANY_CONTAINER';
export type ExecutionMode = 'ONE_OFF' | 'CONTINUOUS';

export interface ComputeSpec {
  readonly platform: RequestedPlatform;
  readonly providerPin?: ComputeProviderPin;
  readonly os?: 'linux' | 'windows';
  readonly arch?: 'amd64' | 'arm64';
  readonly mode: ExecutionMode;
  readonly runtimeImage?: string;
  readonly imagePullCredentialRef?: CredentialRef;
  readonly resources?: ResourceLimits;
  readonly timeouts: ExecutionTimeouts;
  readonly gitlabOptions?: GitLabOptions;
}

export interface LifecycleCommands {
  readonly execute?: readonly string[];
  readonly save?: readonly string[];
  readonly terminate?: readonly string[];
}

export interface NormalizedDtConfig {
  readonly schemaVersion: string;
  readonly metadata: {
    readonly dtId: string;
    readonly version: string;
  };
  readonly stagedArtifacts: readonly StagedArtifact[];
  readonly runtimeConnections: readonly RuntimeConnection[];
  readonly runtimeParameters: Readonly<Record<string, unknown>>;
  readonly compute: ComputeSpec;
  readonly lifecycleCommands?: LifecycleCommands;
  readonly rawDocument: Readonly<Record<string, unknown>>;
}

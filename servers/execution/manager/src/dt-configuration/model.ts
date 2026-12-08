export type ConfigScope = 'user' | 'platform';

export interface CredentialRef {
  readonly scope: ConfigScope;
  readonly name: string;
}

export interface ComputeProviderPin {
  readonly scope: ConfigScope;
  readonly name: string;
}

export interface GitSource {
  readonly type: 'git';
  readonly uri: string;
  readonly branch?: string;
  readonly tag?: string;
  readonly commit?: string;
  readonly subpath?: string;
  readonly credentialRef?: CredentialRef;
}

export interface InlineSource {
  readonly type: 'inline';
  readonly files: Readonly<Record<string, string>>;
}

export interface S3Source {
  readonly type: 's3';
  readonly uri: string;
  readonly credentialRef?: CredentialRef;
}

export interface HttpSource {
  readonly type: 'http';
  readonly uri: string;
  readonly credentialRef?: CredentialRef;
}

export type StagedAssetSource = GitSource | InlineSource;
export type LinkedAssetSource = S3Source | HttpSource | GitSource;
export type ExecutionMode = 'one_off' | 'continuous';
export type DtConfigPartKind =
  | 'manifest'
  | 'asset'
  | 'infrastructure'
  | 'external-service'
  | 'physical-twin';

export interface LifecycleCommands {
  readonly execute: readonly string[];
  readonly save?: readonly string[];
  readonly terminate?: readonly string[];
}

export interface DtManifest {
  readonly id: string;
  readonly version: string | null;
  readonly mode: ExecutionMode;
  readonly workingDir?: string;
  readonly lifecycle: LifecycleCommands;
  readonly parameters?: Readonly<Record<string, unknown>>;
}

export interface StagedAsset {
  readonly name: string;
  readonly mode: 'stage';
  readonly targetPath: string;
  readonly source: StagedAssetSource;
  readonly parameters?: Readonly<Record<string, unknown>>;
}

export interface LinkedAsset {
  readonly name: string;
  readonly mode: 'link';
  readonly source: LinkedAssetSource;
  readonly parameters?: Readonly<Record<string, unknown>>;
}

export type NormalizedAsset = StagedAsset | LinkedAsset;

export interface ResourceLimits {
  readonly cpuCores?: number;
  readonly memoryMb?: number;
  readonly pidsLimit?: number;
  readonly gpuCount?: number;
}

export interface ExecutionTimeouts {
  readonly stagingSec: number;
  readonly maxRuntimeSec?: number;
  readonly saveSec: number;
  readonly terminateSec: number;
}

export interface InfrastructureSpec {
  readonly provider?: ComputeProviderPin;
  readonly image: string;
  readonly imagePullCredentialRef?: CredentialRef;
  readonly os?: 'linux' | 'windows';
  readonly arch?: 'amd64' | 'arm64';
  readonly resources?: ResourceLimits;
  readonly timeouts: ExecutionTimeouts;
}

export interface ExternalService {
  readonly name: string;
  readonly endpoint: string;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly credentialRef?: CredentialRef;
}

export interface ViaPhysicalTwinConnection {
  readonly via: string;
  readonly config?: Readonly<Record<string, unknown>>;
}

export interface DirectPhysicalTwinConnection {
  readonly endpoint: string;
  readonly credentialRef?: CredentialRef;
  readonly config?: Readonly<Record<string, unknown>>;
}

export type PhysicalTwinConnection =
  ViaPhysicalTwinConnection | DirectPhysicalTwinConnection;

export interface PhysicalTwin {
  readonly name: string;
  readonly connections?: readonly PhysicalTwinConnection[];
  readonly parameters?: Readonly<Record<string, unknown>>;
}

export interface NormalizedDtConfig {
  readonly manifest: DtManifest;
  readonly assets: readonly NormalizedAsset[];
  readonly infrastructure: InfrastructureSpec;
  readonly externalServices: readonly ExternalService[];
  readonly physicalTwins: readonly PhysicalTwin[];
  readonly rawDocuments: readonly Readonly<Record<string, unknown>>[];
}

export function isStagedAsset(asset: NormalizedAsset): asset is StagedAsset {
  return asset.mode === 'stage';
}

export function isLinkedAsset(asset: NormalizedAsset): asset is LinkedAsset {
  return asset.mode === 'link';
}

export function getStagedAssets(
  config: NormalizedDtConfig,
): readonly StagedAsset[] {
  return config.assets.filter(isStagedAsset);
}

export function getLinkedAssets(
  config: NormalizedDtConfig,
): readonly LinkedAsset[] {
  return config.assets.filter(isLinkedAsset);
}

export function isDirectPhysicalTwinConnection(
  conn: PhysicalTwinConnection,
): conn is DirectPhysicalTwinConnection {
  return 'endpoint' in conn;
}

export function requiresNetworkEgress(config: NormalizedDtConfig): boolean {
  if (config.externalServices.length > 0) return true;
  if (config.assets.some(isLinkedAsset)) return true;
  return config.physicalTwins.some(
    (pt) => pt.connections?.some(isDirectPhysicalTwinConnection) ?? false,
  );
}

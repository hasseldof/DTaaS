import type { Readable } from 'node:stream';
import type { SecretPayload } from '../../credentials/index.js';
import type { StagedArtifact } from '../../dt-configuration/index.js';

export type ArchiveDeliverer = (archive: Readable) => Promise<void>;

export interface AssetArchiveLimits {
  readonly maxFiles: number;
  readonly maxTotalBytes: number;
}

export interface AssetStagingOptions {
  readonly uid?: number;
  readonly gid?: number;
  readonly lifecycleExecutablePaths?: ReadonlySet<string>;
  readonly signal?: AbortSignal;
  readonly limits?: AssetArchiveLimits;
}

export interface IAssetStager {
  stageAll(
    artifacts: readonly StagedArtifact[],
    credentials: Readonly<Record<string, SecretPayload>>,
    deliver: ArchiveDeliverer,
    options?: AssetStagingOptions,
  ): Promise<void>;
}

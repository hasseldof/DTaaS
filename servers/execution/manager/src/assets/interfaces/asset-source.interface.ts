import type { SecretPayload } from '../../credentials/index.js';
import type {
  StagedArtifact,
  StagedArtifactSource,
} from '../../dt-configuration/index.js';
import type { ArchiveBudgetTracker } from '../asset-archive.builder.js';
import type {
  ArchiveDeliverer,
  AssetArchiveLimits,
} from './asset-stager.interface.js';

export interface StagedSourceItem<
  TSource extends StagedArtifactSource = StagedArtifactSource,
> {
  readonly index: number;
  readonly artifact: StagedArtifact & { readonly source: TSource };
  readonly credential?: SecretPayload;
}

export interface AssetBatchContext {
  readonly uid: number;
  readonly gid: number;
  readonly lifecycleExecutablePaths: ReadonlySet<string>;
  readonly limits: AssetArchiveLimits;
  readonly tracker: ArchiveBudgetTracker;
  readonly signal?: AbortSignal;
}

export interface IPreparedAssetBatch {
  streamItem(index: number, deliver: ArchiveDeliverer): Promise<void>;
  dispose(): Promise<void>;
}

export interface IAssetSource<
  TSource extends StagedArtifactSource = StagedArtifactSource,
> {
  readonly kind: TSource['kind'];
  prepareBatch(
    items: readonly StagedSourceItem<TSource>[],
    ctx: AssetBatchContext,
  ): Promise<IPreparedAssetBatch>;
}

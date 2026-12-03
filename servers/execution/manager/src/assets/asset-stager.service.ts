import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../common/errors/app.error.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import type { SecretPayload } from '../credentials/index.js';
import type {
  StagedArtifact,
  StagedArtifactSource,
} from '../dt-configuration/index.js';
import { ArchiveBudgetTracker } from './asset-archive.builder.js';
import { ASSET_SOURCES } from './assets.tokens.js';
import type {
  AssetBatchContext,
  IAssetSource,
  IPreparedAssetBatch,
  StagedSourceItem,
} from './interfaces/asset-source.interface.js';
import type {
  ArchiveDeliverer,
  AssetStagingOptions,
  IAssetStager,
} from './interfaces/asset-stager.interface.js';

@Injectable()
export default class AssetStagerService implements IAssetStager {
  private readonly sources: ReadonlyMap<
    StagedArtifactSource['kind'],
    IAssetSource
  >;

  constructor(
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
    @Inject(ASSET_SOURCES) sources: readonly IAssetSource[],
  ) {
    this.sources = new Map(sources.map((src) => [src.kind, src]));
  }

  async stageAll(
    artifacts: readonly StagedArtifact[],
    credentials: Readonly<Record<string, SecretPayload>>,
    deliver: ArchiveDeliverer,
    options: AssetStagingOptions = {},
  ): Promise<void> {
    if (artifacts.length === 0) return;

    const cfgLimits = this.config.getAssets();
    const limits = options.limits ?? {
      maxFiles: cfgLimits.maxFiles,
      maxTotalBytes: cfgLimits.maxTotalBytes,
    };
    const tracker = new ArchiveBudgetTracker(limits);
    const batchCtx: AssetBatchContext = {
      uid: options.uid ?? 1000,
      gid: options.gid ?? 1000,
      lifecycleExecutablePaths:
        options.lifecycleExecutablePaths ?? new Set<string>(),
      limits,
      tracker,
      signal: options.signal,
    };

    const grouped = new Map<StagedArtifactSource['kind'], StagedSourceItem[]>();
    artifacts.forEach((artifact, index) => {
      const credential =
        credentials[`staged:${artifact.name}`] ?? credentials[artifact.name];
      const list = grouped.get(artifact.source.kind) ?? [];
      list.push({ index, artifact, credential });
      grouped.set(artifact.source.kind, list);
    });

    const preparedBatches: IPreparedAssetBatch[] = [];
    const batchByIndex = new Map<number, IPreparedAssetBatch>();

    try {
      for (const [kind, items] of grouped.entries()) {
        const source = this.sources.get(kind);
        if (!source) {
          throw new AppError(
            'bad_request',
            `Unsupported staged asset source kind "${kind}"`,
          );
        }
        const batch = await source.prepareBatch(items, batchCtx);
        preparedBatches.push(batch);
        for (const item of items) {
          batchByIndex.set(item.index, batch);
        }
      }

      for (let i = 0; i < artifacts.length; i += 1) {
        const batch = batchByIndex.get(i);
        if (!batch) {
          throw new AppError(
            'internal_error',
            `No prepared batch for staged artifact index ${i}`,
          );
        }
        await batch.streamItem(i, deliver);
      }
    } finally {
      await Promise.all(
        preparedBatches.map((batch) => batch.dispose().catch(() => {})),
      );
    }
  }
}

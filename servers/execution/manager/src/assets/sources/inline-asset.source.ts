import { Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app.error.js';
import type { InlineStoreLocator } from '../../dt-configuration/index.js';
import {
  packInlineFiles,
  streamTarToDeliverer,
} from '../asset-archive.builder.js';
import type {
  AssetBatchContext,
  IAssetSource,
  IPreparedAssetBatch,
  StagedSourceItem,
} from '../interfaces/asset-source.interface.js';
import type { ArchiveDeliverer } from '../interfaces/asset-stager.interface.js';

@Injectable()
export default class InlineAssetSource implements IAssetSource<InlineStoreLocator> {
  readonly kind = 'inline' as const;

  async prepareBatch(
    items: readonly StagedSourceItem<InlineStoreLocator>[],
    ctx: AssetBatchContext,
  ): Promise<IPreparedAssetBatch> {
    const byIndex = new Map(items.map((item) => [item.index, item]));

    return {
      streamItem: async (index: number, deliver: ArchiveDeliverer) => {
        const entry = byIndex.get(index);
        if (!entry) {
          throw new AppError(
            'internal_error',
            `Prepared inline batch is missing staged artifact index ${index}`,
          );
        }
        await streamTarToDeliverer(deliver, (pack) =>
          packInlineFiles(
            pack,
            entry.artifact.source.files,
            entry.artifact.mountPath,
            {
              uid: ctx.uid,
              gid: ctx.gid,
              tracker: ctx.tracker,
              lifecycleExecutablePaths: ctx.lifecycleExecutablePaths,
            },
          ),
        );
      },
      dispose: async () => {},
    };
  }
}

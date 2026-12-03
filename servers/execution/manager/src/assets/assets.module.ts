import { Module } from '@nestjs/common';
import AssetStagerService from './asset-stager.service.js';
import { ASSET_SOURCES, ASSETS_STAGER } from './assets.tokens.js';
import GitAssetSource from './sources/git-asset.source.js';
import InlineAssetSource from './sources/inline-asset.source.js';

@Module({
  providers: [
    GitAssetSource,
    InlineAssetSource,
    {
      provide: ASSET_SOURCES,
      inject: [GitAssetSource, InlineAssetSource],
      useFactory: (git: GitAssetSource, inline: InlineAssetSource) => [
        git,
        inline,
      ],
    },
    AssetStagerService,
    {
      provide: ASSETS_STAGER,
      useExisting: AssetStagerService,
    },
  ],
  exports: [ASSETS_STAGER, AssetStagerService],
})
export default class AssetsModule {}

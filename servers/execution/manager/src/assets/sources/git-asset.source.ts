import { Inject, Injectable, Optional } from '@nestjs/common';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppError } from '../../common/errors/app.error.js';
import { CONFIG_SERVICE, type IConfig } from '../../config/config.interface.js';
import type { GitSource } from '../../dt-configuration/index.js';
import {
  packLocalPath,
  sanitizeRelativePath,
  streamTarToDeliverer,
} from '../asset-archive.builder.js';
import { ASSETS_GIT_EXEC } from '../assets.tokens.js';
import type {
  AssetBatchContext,
  IAssetSource,
  IPreparedAssetBatch,
  StagedSourceItem,
} from '../interfaces/asset-source.interface.js';
import type { ArchiveDeliverer } from '../interfaces/asset-stager.interface.js';
import {
  assertHttpsGitUrl,
  checkoutGitRepo,
  createDefaultGitExec,
  type GitExecFn,
} from './git-cli.utils.js';

interface PreparedRepo {
  readonly repoDir: string;
  readonly executablePaths: ReadonlySet<string>;
}

interface ItemLocation {
  readonly item: StagedSourceItem<GitSource>;
  readonly repo: PreparedRepo;
  readonly sourcePath: string;
}

function credentialGroupKey(item: StagedSourceItem<GitSource>): string {
  const ref = item.artifact.source.credentialRef;
  if (ref !== undefined) {
    return `ref:${ref.scope}:${ref.name}`;
  }
  if (item.credential === undefined) {
    return 'none';
  }
  return `direct:${JSON.stringify(item.credential)}`;
}

async function resolveVerifiedSubpath(
  resolvedRoot: string,
  cleanSubpath: string | undefined,
  repoUri: string,
): Promise<string> {
  const sourcePath = cleanSubpath
    ? path.resolve(resolvedRoot, cleanSubpath)
    : resolvedRoot;
  const rel = path.relative(resolvedRoot, sourcePath);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new AppError(
      'bad_request',
      `Staged git subpath "${cleanSubpath}" escapes repository root`,
    );
  }
  try {
    await lstat(sourcePath);
  } catch {
    throw new AppError(
      'bad_request',
      `Git asset subpath "${cleanSubpath ?? '.'}" was not found in repository "${repoUri}"`,
    );
  }
  return sourcePath;
}

@Injectable()
export default class GitAssetSource implements IAssetSource<GitSource> {
  readonly kind = 'git' as const;

  constructor(
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
    @Optional() @Inject(ASSETS_GIT_EXEC) private readonly gitExec?: GitExecFn,
  ) {}

  async prepareBatch(
    items: readonly StagedSourceItem<GitSource>[],
    ctx: AssetBatchContext,
  ): Promise<IPreparedAssetBatch> {
    const groups = new Map<string, StagedSourceItem<GitSource>[]>();
    for (const item of items) {
      assertHttpsGitUrl(item.artifact.source.uri);
      if (item.artifact.source.subpath !== undefined) {
        sanitizeRelativePath(item.artifact.source.subpath);
      }
      const key = [
        item.artifact.source.uri,
        item.artifact.source.branch ?? '',
        item.artifact.source.tag ?? '',
        item.artifact.source.commit ?? '',
        credentialGroupKey(item),
      ].join('\0');
      const list = groups.get(key) ?? [];
      list.push(item);
      groups.set(key, list);
    }

    const tempDirs: string[] = [];
    const locations = new Map<number, ItemLocation>();
    const runGit =
      this.gitExec ??
      createDefaultGitExec(this.config.getAssets().gitTimeoutMs);

    try {
      for (const group of groups.values()) {
        const first = group[0];
        const repoDir = await mkdtemp(path.join(os.tmpdir(), 'dtaas-stage-'));
        tempDirs.push(repoDir);

        const wantsFullTree = group.some(
          (i) => i.artifact.source.subpath === undefined,
        );
        const sparseSubpaths = wantsFullTree
          ? undefined
          : [
              ...new Set(
                group.map((i) =>
                  sanitizeRelativePath(i.artifact.source.subpath as string),
                ),
              ),
            ];

        const executablePaths = await checkoutGitRepo(
          runGit,
          first.artifact.source.uri,
          repoDir,
          {
            branch: first.artifact.source.branch,
            tag: first.artifact.source.tag,
            commit: first.artifact.source.commit,
            sparseSubpaths,
            credential: first.credential,
            timeoutMs: this.config.getAssets().gitTimeoutMs,
            signal: ctx.signal,
          },
        );

        const resolvedRoot = path.resolve(repoDir);
        const repo: PreparedRepo = { repoDir: resolvedRoot, executablePaths };
        for (const item of group) {
          const cleanSubpath = item.artifact.source.subpath
            ? sanitizeRelativePath(item.artifact.source.subpath)
            : undefined;
          const sourcePath = await resolveVerifiedSubpath(
            resolvedRoot,
            cleanSubpath,
            first.artifact.source.uri,
          );
          locations.set(item.index, { item, repo, sourcePath });
        }
      }
    } catch (error: unknown) {
      await Promise.all(
        tempDirs.map((dir) =>
          rm(dir, { recursive: true, force: true }).catch(() => {}),
        ),
      );
      throw error;
    }

    return {
      streamItem: async (index: number, deliver: ArchiveDeliverer) => {
        const loc = locations.get(index);
        if (!loc) {
          throw new AppError(
            'internal_error',
            `Prepared git batch is missing staged artifact index ${index}`,
          );
        }
        await streamTarToDeliverer(deliver, (pack) =>
          packLocalPath(pack, loc.sourcePath, loc.item.artifact.targetPath, {
            uid: ctx.uid,
            gid: ctx.gid,
            tracker: ctx.tracker,
            repoRoot: loc.repo.repoDir,
            executablePaths: loc.repo.executablePaths,
            lifecycleExecutablePaths: ctx.lifecycleExecutablePaths,
          }),
        );
      },
      dispose: async () => {
        await Promise.all(
          tempDirs.map((dir) =>
            rm(dir, { recursive: true, force: true }).catch(() => {}),
          ),
        );
      },
    };
  }
}

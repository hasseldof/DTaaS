import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { describe, expect, it } from '@jest/globals';
import tar from 'tar-stream';
import AssetStagerService from '../../../src/assets/asset-stager.service.js';
import GitAssetSource from '../../../src/assets/sources/git-asset.source.js';
import type { GitExecFn } from '../../../src/assets/sources/git-cli.utils.js';
import InlineAssetSource from '../../../src/assets/sources/inline-asset.source.js';
import type { IConfig } from '../../../src/config/config.interface.js';
import type { StagedArtifact } from '../../../src/dt-configuration/index.js';

function makeConfig(maxFiles = 50, maxTotalBytes = 1024 * 1024): IConfig {
  return {
    getAssets: () => ({
      maxFiles,
      maxTotalBytes,
      gitTimeoutMs: 5000,
    }),
  } as unknown as IConfig;
}

async function collectFileNames(
  readable: Readable,
): Promise<Array<{ name: string; mode?: number }>> {
  return new Promise((resolve, reject) => {
    const extract = tar.extract();
    const out: Array<{ name: string; mode?: number }> = [];
    readable.on('error', reject);
    extract.on('entry', (header, stream, next) => {
      if (header.type === 'file') {
        out.push({ name: header.name, mode: header.mode });
      }
      stream.resume();
      stream.on('end', next);
    });
    extract.on('error', reject);
    extract.on('finish', () => resolve(out));
    readable.pipe(extract);
  });
}

describe('AssetStagerService', () => {
  it('streams mixed git and inline artifacts in declaration order and always disposes batches', async () => {
    const config = makeConfig();
    const fakeGit: GitExecFn = async (args) => {
      if (args[0] === 'clone') {
        const dest = args[args.length - 1];
        mkdirSync(dest, { recursive: true });
        writeFileSync(path.join(dest, 'main.py'), 'print("hello")\n');
      }
      if (args.includes('ls-files')) {
        return { stdout: '', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    };

    const gitSource = new GitAssetSource(config, fakeGit);
    const inlineSource = new InlineAssetSource();

    let disposedCount = 0;
    const trackedGitSource = {
      kind: 'git' as const,
      prepareBatch: async (
        ...args: Parameters<typeof gitSource.prepareBatch>
      ) => {
        const batch = await gitSource.prepareBatch(...args);
        return {
          streamItem: batch.streamItem,
          dispose: async () => {
            disposedCount += 1;
            await batch.dispose();
          },
        };
      },
    };

    const stager = new AssetStagerService(config, [
      trackedGitSource,
      inlineSource,
    ]);

    const artifacts: StagedArtifact[] = [
      {
        name: 'repo-code',
        assetType: 'dt',
        mountPath: '/dt',
        source: { kind: 'git', uri: 'https://gitlab.example.org/dt.git' },
        credentialRef: { scope: 'user', name: 'my-git' },
      },
      {
        name: 'overlay',
        assetType: 'tool',
        mountPath: '/dt/bin',
        source: {
          kind: 'inline',
          files: { 'save.sh': '#!/bin/sh\necho save\n' },
        },
      },
      {
        name: 'extra-cfg',
        assetType: 'data',
        mountPath: '/dt/cfg',
        source: {
          kind: 'inline',
          files: { 'params.json': '{"a":1}' },
        },
      },
    ];

    const delivered: Array<{ name: string; mode?: number }> = [];
    await stager.stageAll(
      artifacts,
      { 'staged:repo-code': { kind: 'token', token: 'tok' } },
      async (stream) => {
        delivered.push(...(await collectFileNames(stream)));
      },
    );

    expect(delivered.map((d) => d.name)).toEqual([
      'dt/main.py',
      'dt/bin/save.sh',
      'dt/cfg/params.json',
    ]);
    expect(delivered[1]?.mode).toBe(0o755);
    expect(disposedCount).toBe(1);

    // Ensure dispose() also runs when delivery fails mid-stream
    disposedCount = 0;
    await expect(
      stager.stageAll(artifacts, {}, async () => {
        throw new Error('docker putArchive failed');
      }),
    ).rejects.toThrow('docker putArchive failed');
    expect(disposedCount).toBe(1);
  });

  it('enforces cumulative file budget across multiple artifacts', async () => {
    const config = makeConfig(2, 1024);
    const stager = new AssetStagerService(config, [new InlineAssetSource()]);
    const artifacts: StagedArtifact[] = [
      {
        name: 'first',
        assetType: 'dt',
        mountPath: '/dt',
        source: { kind: 'inline', files: { 'a.txt': '1', 'b.txt': '2' } },
      },
      {
        name: 'second',
        assetType: 'data',
        mountPath: '/dt/data',
        source: { kind: 'inline', files: { 'c.txt': '3' } },
      },
    ];

    await expect(
      stager.stageAll(artifacts, {}, async (s) => {
        await collectFileNames(s);
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

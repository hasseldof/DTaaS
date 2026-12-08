import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { describe, expect, it } from '@jest/globals';
import tar from 'tar-stream';
import { ArchiveBudgetTracker } from '../../../src/assets/asset-archive.builder.js';
import type { AssetBatchContext } from '../../../src/assets/interfaces/asset-source.interface.js';
import GitAssetSource from '../../../src/assets/sources/git-asset.source.js';
import {
  buildGitAuthEnv,
  resolveGitRefspec,
  scrubGitSecrets,
  type GitExecFn,
} from '../../../src/assets/sources/git-cli.utils.js';
import type { IConfig } from '../../../src/config/config.interface.js';

function makeConfig(): IConfig {
  return {
    getAssets: () => ({
      maxFiles: 50,
      maxTotalBytes: 1024 * 1024,
      gitTimeoutMs: 5000,
    }),
  } as unknown as IConfig;
}

function makeBatchCtx(signal?: AbortSignal): AssetBatchContext {
  const limits = { maxFiles: 50, maxTotalBytes: 1024 * 1024 };
  return {
    uid: 1000,
    gid: 1000,
    lifecycleExecutablePaths: new Set(['/dt/run.py']),
    limits,
    tracker: new ArchiveBudgetTracker(limits),
    signal,
  };
}

async function listTarEntries(readable: Readable): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const extract = tar.extract();
    const names: string[] = [];
    extract.on('entry', (header, stream, next) => {
      names.push(`${header.type}:${header.name}`);
      stream.resume();
      stream.on('end', next);
    });
    extract.on('error', reject);
    extract.on('finish', () => resolve(names));
    readable.pipe(extract);
  });
}

describe('GitAssetSource & git-cli.utils', () => {
  it('resolves explicit branch/tag/commit refspecs unambiguously', () => {
    expect(resolveGitRefspec({ branch: 'main' })).toBe('refs/heads/main');
    expect(resolveGitRefspec({ tag: 'v1.0.0' })).toBe('refs/tags/v1.0.0');
    const sha = '0123456789abcdef0123456789abcdef01234567';
    expect(resolveGitRefspec({ commit: sha })).toBe(sha);
    expect(resolveGitRefspec({})).toBe('HEAD');
    expect(() => resolveGitRefspec({ branch: 'main', tag: 'main' })).toThrow(
      /at most one/i,
    );
  });

  it('rejects non-HTTPS or option-injected URIs and scrubs tokens and basic headers', async () => {
    const source = new GitAssetSource(makeConfig());
    for (const uri of [
      'http://git.example.org/repo.git',
      'ssh://git@git.example.org/repo.git',
      'file:///tmp/repo',
      '-u/evil/payload',
    ]) {
      await expect(
        source.prepareBatch(
          [
            {
              index: 0,
              artifact: {
                name: 'bad',
                mode: 'stage',
                targetPath: '/dt',
                source: { type: 'git', uri },
              },
            },
          ],
          makeBatchCtx(),
        ),
      ).rejects.toMatchObject({ status: 400 });
    }

    const tokenEnv = buildGitAuthEnv({
      kind: 'token',
      token: 'glpat-secret123',
    });
    expect(tokenEnv.GIT_TERMINAL_PROMPT).toBe('0');
    expect(tokenEnv.GIT_CONFIG_COUNT).toBe('2');
    const tokenB64 = Buffer.from('oauth2:glpat-secret123', 'utf8').toString(
      'base64',
    );
    expect(tokenEnv.GIT_CONFIG_VALUE_1).toBe(
      `Authorization: Basic ${tokenB64}`,
    );
    expect(
      scrubGitSecrets(`auth glpat-secret123 (${tokenB64}) failed`, {
        kind: 'token',
        token: 'glpat-secret123',
      }),
    ).toBe('auth [REDACTED] ([REDACTED]) failed');

    const basicEnv = buildGitAuthEnv({
      kind: 'basic',
      username: 'alice',
      password: 'pw!',
    });
    const basicB64 = Buffer.from('alice:pw!', 'utf8').toString('base64');
    expect(basicEnv.GIT_CONFIG_VALUE_1).toBe(
      `Authorization: Basic ${basicB64}`,
    );
  });

  it('deduplicates clones per (uri, selector, credentialRef), supports 40-char SHA & sparse paths, forwards AbortSignal, and disposes temp dirs', async () => {
    const invocations: Array<{
      args: readonly string[];
      hasSignal: boolean;
      hasAuth: boolean;
    }> = [];
    const createdDirs: string[] = [];

    const fakeGit: GitExecFn = async (args, env, signal) => {
      invocations.push({
        args,
        hasSignal: signal !== undefined,
        hasAuth: env.GIT_CONFIG_VALUE_1 !== undefined,
      });

      if (args[0] === 'init') {
        const dir = args[1];
        createdDirs.push(dir);
        mkdirSync(path.join(dir, 'models'), { recursive: true });
        mkdirSync(path.join(dir, 'tools'), { recursive: true });
        writeFileSync(path.join(dir, 'models', 'm.py'), 'print(1)\n');
        writeFileSync(path.join(dir, 'tools', 'exec.sh'), 'echo ok\n');
      }
      if (args.includes('ls-files')) {
        return { stdout: '100755 hash 0\ttools/exec.sh\0', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    };

    const controller = new AbortController();
    const source = new GitAssetSource(makeConfig(), fakeGit);
    const sha = '0123456789abcdef0123456789abcdef01234567';

    const batch = await source.prepareBatch(
      [
        {
          index: 0,
          artifact: {
            name: 'model',
            mode: 'stage',
            targetPath: '/dt/model',
            source: {
              type: 'git',
              uri: 'https://gitlab.example.org/repo.git',
              commit: sha,
              subpath: 'models',
              credentialRef: { scope: 'user', name: 'git-token' },
            },
          },
          credential: { kind: 'token', token: 'tok' },
        },
        {
          index: 1,
          artifact: {
            name: 'tool',
            mode: 'stage',
            targetPath: '/dt/tools',
            source: {
              type: 'git',
              uri: 'https://gitlab.example.org/repo.git',
              commit: sha,
              subpath: 'tools',
              credentialRef: { scope: 'user', name: 'git-token' },
            },
          },
          credential: { kind: 'token', token: 'tok' },
        },
      ],
      makeBatchCtx(controller.signal),
    );

    expect(createdDirs).toHaveLength(1);
    expect(existsSync(createdDirs[0])).toBe(true);
    expect(invocations.some((i) => i.args[0] === 'init')).toBe(true);
    expect(
      invocations.some(
        (i) =>
          i.args.includes('sparse-checkout') &&
          i.args.includes('--') &&
          i.args.includes('/models') &&
          i.args.includes('/tools'),
      ),
    ).toBe(true);
    expect(invocations.every((i) => i.hasSignal && i.hasAuth)).toBe(true);

    const streamed: string[] = [];
    await batch.streamItem(0, async (s) => {
      streamed.push(...(await listTarEntries(s)));
    });
    expect(streamed).toContain('file:dt/model/m.py');

    await batch.dispose();
    expect(existsSync(createdDirs[0])).toBe(false);
  });

  it('cleans up temp dir if git fetch fails mid-batch', async () => {
    const dirs: string[] = [];
    const failingGit: GitExecFn = async (args) => {
      if (args[0] === 'init') {
        dirs.push(args[1]);
        return { stdout: '', stderr: '' };
      }
      if (args.includes('fetch')) {
        throw new Error('fatal: auth failed for glpat-xyz');
      }
      return { stdout: '', stderr: '' };
    };
    const source = new GitAssetSource(makeConfig(), failingGit);
    await expect(
      source.prepareBatch(
        [
          {
            index: 0,
            artifact: {
              name: 'dt',
              mode: 'stage',
              targetPath: '/dt',
              source: {
                type: 'git',
                uri: 'https://gitlab.example.org/repo.git',
              },
            },
            credential: { kind: 'token', token: 'glpat-xyz' },
          },
        ],
        makeBatchCtx(),
      ),
    ).rejects.toThrow(/\[REDACTED\]/);

    expect(dirs).toHaveLength(1);
    expect(existsSync(dirs[0])).toBe(false);
  });

  it('isolates clones when items on the same (uri, branch) use different or absent credentials', async () => {
    const authHeaders: Array<string | undefined> = [];
    const fakeGit: GitExecFn = async (args, env) => {
      if (args[0] === 'init') {
        authHeaders.push(env.GIT_CONFIG_VALUE_1);
        const dir = args[1];
        mkdirSync(path.join(dir, 'pub'), { recursive: true });
        mkdirSync(path.join(dir, 'priv'), { recursive: true });
        writeFileSync(path.join(dir, 'pub', 'a.txt'), 'a');
        writeFileSync(path.join(dir, 'priv', 'b.txt'), 'b');
      }
      return { stdout: '', stderr: '' };
    };

    const source = new GitAssetSource(makeConfig(), fakeGit);
    const batch = await source.prepareBatch(
      [
        {
          index: 0,
          artifact: {
            name: 'public-part',
            mode: 'stage',
            targetPath: '/dt/pub',
            source: {
              type: 'git',
              uri: 'https://gitlab.example.org/repo.git',
              branch: 'main',
              subpath: 'pub',
            },
          },
        },
        {
          index: 1,
          artifact: {
            name: 'private-part',
            mode: 'stage',
            targetPath: '/dt/priv',
            source: {
              type: 'git',
              uri: 'https://gitlab.example.org/repo.git',
              branch: 'main',
              subpath: 'priv',
              credentialRef: { scope: 'user', name: 'token-b' },
            },
          },
          credential: { kind: 'token', token: 'secret-b' },
        },
      ],
      makeBatchCtx(),
    );

    expect(authHeaders).toHaveLength(2);
    expect(authHeaders[0]).toBeUndefined();
    expect(authHeaders[1]).toContain('Authorization: Basic ');
    await batch.dispose();
  });

  it('fails eagerly in prepareBatch and cleans up temp dir when a requested subpath is missing', async () => {
    const createdDirs: string[] = [];
    const fakeGit: GitExecFn = async (args) => {
      if (args[0] === 'init') {
        const dir = args[1];
        createdDirs.push(dir);
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, 'README.md'), 'hi');
      }
      return { stdout: '', stderr: '' };
    };

    const source = new GitAssetSource(makeConfig(), fakeGit);
    await expect(
      source.prepareBatch(
        [
          {
            index: 0,
            artifact: {
              name: 'missing',
              mode: 'stage',
              targetPath: '/dt/model',
              source: {
                type: 'git',
                uri: 'https://gitlab.example.org/repo.git',
                subpath: 'nonexistent/dir',
              },
            },
          },
        ],
        makeBatchCtx(),
      ),
    ).rejects.toMatchObject({ status: 400 });

    expect(createdDirs).toHaveLength(1);
    expect(existsSync(createdDirs[0])).toBe(false);
  });
});

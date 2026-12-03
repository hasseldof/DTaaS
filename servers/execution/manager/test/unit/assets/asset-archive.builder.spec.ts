import {
  createReadStream,
  type Dirent,
  mkdirSync,
  mkdtempSync,
  rmSync,
  type Stats,
  writeFileSync,
} from 'node:fs';
import { lstat, readdir, readlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from '@jest/globals';
import tar from 'tar-stream';
import {
  ArchiveBudgetTracker,
  type LocalFsOps,
  packInlineFiles,
  packLocalPath,
  sanitizeRelativePath,
  streamTarToDeliverer,
  validateSymlinkTarget,
} from '../../../src/assets/asset-archive.builder.js';

interface ExtractedEntry {
  readonly name: string;
  readonly type: string | null | undefined;
  readonly mode?: number;
  readonly uid?: number;
  readonly gid?: number;
  readonly linkname?: string | null;
  readonly content: string;
}

async function extractTarStream(readable: Readable): Promise<ExtractedEntry[]> {
  return new Promise((resolve, reject) => {
    const extract = tar.extract();
    const entries: ExtractedEntry[] = [];
    readable.on('error', reject);
    extract.on('entry', (header, stream, next) => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: unknown) => {
        if (Buffer.isBuffer(chunk)) chunks.push(chunk);
        else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
      });
      stream.on('error', next);
      stream.on('end', () => {
        entries.push({
          name: header.name,
          type: header.type,
          mode: header.mode,
          uid: header.uid,
          gid: header.gid,
          linkname: header.linkname,
          content: Buffer.concat(chunks).toString('utf8'),
        });
        next();
      });
      stream.resume();
    });
    extract.on('error', reject);
    extract.on('finish', () => resolve(entries));
    readable.pipe(extract);
  });
}

describe('AssetArchiveBuilder', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(path.join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stamps mount directories with uid/gid and preserves 0755 vs 0644 modes', async () => {
    const repo = makeTempDir('execms-tar-');
    mkdirSync(path.join(repo, 'scripts'));
    writeFileSync(path.join(repo, 'scripts', 'run'), '#!/bin/sh\necho hi\n');
    writeFileSync(path.join(repo, 'helper.sh'), 'echo helper\n');
    writeFileSync(path.join(repo, 'data.json'), '{"x":1}\n');
    writeFileSync(path.join(repo, 'entrypoint'), 'exec python3 app.py\n');

    let extracted: ExtractedEntry[] = [];
    const tracker = new ArchiveBudgetTracker({
      maxFiles: 20,
      maxTotalBytes: 4096,
    });

    await streamTarToDeliverer(
      async (stream) => {
        extracted = await extractTarStream(stream);
      },
      (pack) =>
        packLocalPath(pack, repo, '/dt/app', {
          uid: 1000,
          gid: 1000,
          tracker,
          repoRoot: repo,
          executablePaths: new Set(['scripts/run']),
          lifecycleExecutablePaths: new Set(['/dt/app/entrypoint']),
        }),
    );

    const byName = new Map(extracted.map((e) => [e.name, e]));
    expect(byName.get('dt/')).toMatchObject({
      type: 'directory',
      uid: 1000,
      gid: 1000,
      mode: 0o755,
    });
    expect(byName.get('dt/app/')).toMatchObject({
      type: 'directory',
      uid: 1000,
      gid: 1000,
    });
    expect(byName.get('dt/app/scripts/')).toMatchObject({
      type: 'directory',
      uid: 1000,
      gid: 1000,
    });
    expect(byName.get('dt/app/scripts/run')).toMatchObject({
      type: 'file',
      uid: 1000,
      gid: 1000,
      mode: 0o755,
    });
    expect(byName.get('dt/app/helper.sh')?.mode).toBe(0o755);
    expect(byName.get('dt/app/entrypoint')?.mode).toBe(0o755);
    expect(byName.get('dt/app/data.json')?.mode).toBe(0o644);
  });

  it('rejects traversal paths and budget breaches across files', async () => {
    expect(() => sanitizeRelativePath('../etc/passwd')).toThrow(/Invalid/);
    expect(() => sanitizeRelativePath('sub/../escape')).toThrow(/Invalid/);
    expect(() => sanitizeRelativePath('bad\0file')).toThrow(/NUL/);

    const maxFilesTracker = new ArchiveBudgetTracker({
      maxFiles: 1,
      maxTotalBytes: 1024,
    });
    await expect(
      streamTarToDeliverer(
        async (stream) => {
          await extractTarStream(stream);
        },
        (pack) =>
          packInlineFiles(pack, { 'a.txt': 'ok', 'b.txt': 'too-many' }, '/dt', {
            uid: 1000,
            gid: 1000,
            tracker: maxFilesTracker,
            lifecycleExecutablePaths: new Set(),
          }),
      ),
    ).rejects.toMatchObject({ status: 400 });

    const maxBytesTracker = new ArchiveBudgetTracker({
      maxFiles: 10,
      maxTotalBytes: 4,
    });
    await expect(
      streamTarToDeliverer(
        async (stream) => {
          await extractTarStream(stream);
        },
        (pack) =>
          packInlineFiles(pack, { 'big.txt': '12345' }, '/dt', {
            uid: 1000,
            gid: 1000,
            tracker: maxBytesTracker,
            lifecycleExecutablePaths: new Set(),
          }),
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('allows intra-root symlinks and rejects escaping or absolute symlinks', async () => {
    const repo = path.resolve('/virtual/repo');
    expect(
      validateSymlinkTarget(
        repo,
        path.join(repo, 'sub', 'good-link'),
        '../target.txt',
        'sub/good-link',
      ),
    ).toBe('../target.txt');
    expect(() =>
      validateSymlinkTarget(
        repo,
        path.join(repo, 'escape-link'),
        '../../etc/passwd',
        'escape-link',
      ),
    ).toThrow(/escapes/);
    expect(() =>
      validateSymlinkTarget(
        repo,
        path.join(repo, 'abs-link'),
        '/etc/passwd',
        'abs-link',
      ),
    ).toThrow(/absolute/);

    const diskRepo = makeTempDir('execms-sym-');
    writeFileSync(path.join(diskRepo, 'target.txt'), 'safe');
    const symlinkPaths = new Map<string, string>([
      [path.join(diskRepo, 'good-link'), 'target.txt'],
    ]);

    const fsWithSymlinks: LocalFsOps = {
      readdir: (async (dir: string, _opts: unknown) => {
        const entries = (await readdir(dir, {
          withFileTypes: true,
        })) as Dirent<string>[];
        for (const key of symlinkPaths.keys()) {
          if (path.dirname(path.resolve(key)) === path.resolve(dir)) {
            entries.push({ name: path.basename(key) } as Dirent<string>);
          }
        }
        return entries;
      }) as unknown as typeof readdir,
      lstat: (async (targetPath: string) => {
        if (symlinkPaths.has(path.resolve(targetPath))) {
          return {
            isSymbolicLink: () => true,
            isDirectory: () => false,
            isFile: () => false,
            size: 0,
            mode: 0o120777,
          } as unknown as Stats;
        }
        return lstat(targetPath);
      }) as unknown as typeof lstat,
      readlink: (async (targetPath: string) => {
        const linkTarget = symlinkPaths.get(path.resolve(targetPath));
        if (linkTarget !== undefined) return linkTarget;
        return readlink(targetPath);
      }) as unknown as typeof readlink,
      createReadStream,
    };

    let extracted: ExtractedEntry[] = [];
    await streamTarToDeliverer(
      async (stream) => {
        extracted = await extractTarStream(stream);
      },
      (pack) =>
        packLocalPath(pack, diskRepo, '/dt', {
          uid: 1000,
          gid: 1000,
          tracker: new ArchiveBudgetTracker({
            maxFiles: 10,
            maxTotalBytes: 1024,
          }),
          repoRoot: diskRepo,
          executablePaths: new Set(),
          lifecycleExecutablePaths: new Set(),
          fsOps: fsWithSymlinks,
        }),
    );

    expect(extracted.find((e) => e.name === 'dt/good-link')).toMatchObject({
      type: 'symlink',
      linkname: 'target.txt',
      uid: 1000,
      gid: 1000,
    });

    symlinkPaths.set(path.join(diskRepo, 'bad-link'), '../../secret.txt');
    await expect(
      streamTarToDeliverer(
        async (stream) => {
          await extractTarStream(stream);
        },
        (pack) =>
          packLocalPath(pack, diskRepo, '/dt', {
            uid: 1000,
            gid: 1000,
            tracker: new ArchiveBudgetTracker({
              maxFiles: 10,
              maxTotalBytes: 1024,
            }),
            repoRoot: diskRepo,
            executablePaths: new Set(),
            lifecycleExecutablePaths: new Set(),
            fsOps: fsWithSymlinks,
          }),
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});

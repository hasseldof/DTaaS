import { createReadStream } from 'node:fs';
import { lstat, readdir, readlink } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import tar from 'tar-stream';
import { AppError } from '../common/errors/app.error.js';
import type {
  ArchiveDeliverer,
  AssetArchiveLimits,
} from './interfaces/asset-stager.interface.js';

export class ArchiveBudgetTracker {
  private fileCount = 0;
  private totalBytes = 0;

  constructor(private readonly limits: AssetArchiveLimits) {}

  addFile(bytes: number): void {
    this.fileCount += 1;
    if (this.fileCount > this.limits.maxFiles) {
      throw new AppError(
        'bad_request',
        `Staged asset file count exceeds limit of ${this.limits.maxFiles}`,
      );
    }
    this.totalBytes += bytes;
    if (this.totalBytes > this.limits.maxTotalBytes) {
      throw new AppError(
        'bad_request',
        `Staged asset total size exceeds limit of ${this.limits.maxTotalBytes} bytes`,
      );
    }
  }
}

export interface LocalFsOps {
  readonly lstat: typeof lstat;
  readonly readdir: typeof readdir;
  readonly readlink: typeof readlink;
  readonly createReadStream: typeof createReadStream;
}

const DEFAULT_LOCAL_FS: LocalFsOps = {
  lstat,
  readdir,
  readlink,
  createReadStream,
};

export interface PackLocalOptions {
  readonly uid: number;
  readonly gid: number;
  readonly tracker: ArchiveBudgetTracker;
  readonly repoRoot: string;
  readonly executablePaths: ReadonlySet<string>;
  readonly lifecycleExecutablePaths: ReadonlySet<string>;
  readonly fsOps?: LocalFsOps;
}

export interface PackInlineOptions {
  readonly uid: number;
  readonly gid: number;
  readonly tracker: ArchiveBudgetTracker;
  readonly lifecycleExecutablePaths: ReadonlySet<string>;
}

export function sanitizeRelativePath(rawPath: string): string {
  if (rawPath.includes('\0')) {
    throw new AppError('bad_request', 'Invalid NUL byte in asset file path');
  }
  const rawForward = rawPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const rawSegments = rawForward.split('/').filter((s) => s.length > 0);
  if (
    rawSegments.length === 0 ||
    rawSegments.some((seg) => seg === '.' || seg === '..')
  ) {
    throw new AppError('bad_request', `Invalid asset file path "${rawPath}"`);
  }
  const normalized = path.posix.normalize(rawForward);
  const stripped = normalized.replace(/^\/+/, '').replace(/\/+$/, '');
  if (
    stripped === '' ||
    stripped === '.' ||
    stripped.startsWith('..') ||
    stripped.includes('/../')
  ) {
    throw new AppError('bad_request', `Invalid asset file path "${rawPath}"`);
  }
  return stripped;
}

export function prefixEntryPath(mountPath: string, relPath: string): string {
  const cleanRel = sanitizeRelativePath(relPath);
  const cleanMount = mountPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (cleanMount === '') return cleanRel;
  return `${sanitizeRelativePath(cleanMount)}/${cleanRel}`;
}

export async function emitMountDirectories(
  pack: tar.Pack,
  mountPath: string,
  relDirs: Iterable<string>,
  uid: number,
  gid: number,
  includeMountItself = true,
): Promise<void> {
  const dirs = new Set<string>();
  const cleanMount = mountPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (cleanMount !== '') {
    const parts = sanitizeRelativePath(cleanMount).split('/');
    const limit = includeMountItself ? parts.length : parts.length - 1;
    for (let i = 1; i <= limit; i += 1) {
      dirs.add(parts.slice(0, i).join('/'));
    }
  }
  for (const relDir of relDirs) {
    const cleanRel = sanitizeRelativePath(relDir);
    const full = cleanMount ? `${cleanMount}/${cleanRel}` : cleanRel;
    const parts = full.split('/');
    for (let i = 1; i <= parts.length; i += 1) {
      dirs.add(parts.slice(0, i).join('/'));
    }
  }
  const ordered = [...dirs].sort((a, b) => {
    const depthDiff = a.split('/').length - b.split('/').length;
    return depthDiff !== 0 ? depthDiff : a.localeCompare(b);
  });
  for (const dir of ordered) {
    await addDirectoryEntry(pack, dir, uid, gid);
  }
}

export async function streamTarToDeliverer(
  deliver: ArchiveDeliverer,
  populate: (pack: tar.Pack) => Promise<void>,
): Promise<void> {
  const pack = tar.pack();
  const output = new PassThrough();
  let firstError: unknown;
  const recordError = (error: unknown): void => {
    if (firstError === undefined) firstError = error;
    const err = error instanceof Error ? error : new Error(String(error));
    if (!pack.destroyed) pack.destroy(err);
    if (!output.destroyed) output.destroy(err);
  };
  pack.on('error', recordError);
  pack.pipe(output);
  const delivered = deliver(output).catch(recordError);
  try {
    await populate(pack);
    if (!pack.destroyed) pack.finalize();
  } catch (error: unknown) {
    recordError(error);
  }
  await delivered;
  if (firstError !== undefined) throw firstError;
}

function addDirectoryEntry(
  pack: tar.Pack,
  dirPath: string,
  uid: number,
  gid: number,
): Promise<void> {
  const name = dirPath.endsWith('/') ? dirPath : `${dirPath}/`;
  return new Promise((resolve, reject) => {
    pack.entry({ name, type: 'directory', mode: 0o755, uid, gid }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function addSymlinkEntry(
  pack: tar.Pack,
  entryName: string,
  linkname: string,
  uid: number,
  gid: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    pack.entry(
      { name: entryName, type: 'symlink', linkname, mode: 0o777, uid, gid },
      (error) => {
        if (error) reject(error);
        else resolve();
      },
    );
  });
}

function resolveExecutableMode(
  entryName: string,
  fsMode: number,
  repoRel: string,
  executablePaths: ReadonlySet<string>,
  lifecycleExecutablePaths: ReadonlySet<string>,
): number {
  const containerPath = `/${entryName}`;
  const isExec =
    executablePaths.has(repoRel) ||
    lifecycleExecutablePaths.has(containerPath) ||
    entryName.endsWith('.sh') ||
    (fsMode & 0o111) !== 0;
  return isExec ? 0o755 : 0o644;
}

async function streamFileEntry(
  pack: tar.Pack,
  fullPath: string,
  entryName: string,
  size: number,
  mode: number,
  uid: number,
  gid: number,
  fsOps: LocalFsOps,
): Promise<void> {
  if (size === 0) {
    await new Promise<void>((resolve, reject) => {
      pack.entry({ name: entryName, size: 0, mode, uid, gid }, '', (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    return;
  }
  const entry = pack.entry({ name: entryName, size, mode, uid, gid });
  await pipeline(fsOps.createReadStream(fullPath), entry);
}

export function validateSymlinkTarget(
  resolvedRoot: string,
  linkFullPath: string,
  target: string,
  relPath: string,
): string {
  if (target.includes('\0') || path.isAbsolute(target)) {
    throw new AppError(
      'bad_request',
      `Unsafe absolute symlink "${relPath}" in staged asset`,
    );
  }
  const resolvedTarget = path.resolve(path.dirname(linkFullPath), target);
  const relToRoot = path.relative(resolvedRoot, resolvedTarget);
  if (
    relToRoot === '..' ||
    relToRoot.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relToRoot)
  ) {
    throw new AppError(
      'bad_request',
      `Unsafe symlink "${relPath}" escapes staged asset root`,
    );
  }
  return target.replace(/\\/g, '/');
}

async function collectDirEntries(
  resolvedRoot: string,
  currentDir: string,
  relDirs: Set<string>,
  fsOps: LocalFsOps,
): Promise<string[]> {
  const entries = (
    await fsOps.readdir(currentDir, { withFileTypes: true })
  ).sort((a, b) => a.name.localeCompare(b.name));
  const filesAndLinks: string[] = [];
  for (const entry of entries) {
    if (entry.name === '.git') continue;
    const fullPath = path.join(currentDir, entry.name);
    const info = await fsOps.lstat(fullPath);
    if (info.isDirectory()) {
      const rel = path.relative(resolvedRoot, fullPath).replace(/\\/g, '/');
      if (rel) relDirs.add(rel);
      const nested = await collectDirEntries(
        resolvedRoot,
        fullPath,
        relDirs,
        fsOps,
      );
      filesAndLinks.push(...nested);
    } else if (info.isFile() || info.isSymbolicLink()) {
      filesAndLinks.push(fullPath);
    }
  }
  return filesAndLinks;
}

export async function packLocalPath(
  pack: tar.Pack,
  sourceRoot: string,
  mountPath: string,
  opts: PackLocalOptions,
): Promise<void> {
  const fsOps = opts.fsOps ?? DEFAULT_LOCAL_FS;
  const resolvedRoot = path.resolve(sourceRoot);
  const rootInfo = await fsOps.lstat(resolvedRoot);
  if (rootInfo.isSymbolicLink()) {
    throw new AppError(
      'bad_request',
      'Staged asset root path cannot be a symlink',
    );
  }
  if (rootInfo.isFile()) {
    const normalizedMount = mountPath.replace(/\\/g, '/');
    const isDirTarget = normalizedMount === '' || normalizedMount.endsWith('/');
    const entryName = isDirTarget
      ? prefixEntryPath(normalizedMount, path.basename(resolvedRoot))
      : sanitizeRelativePath(normalizedMount);
    await emitMountDirectories(
      pack,
      mountPath,
      [],
      opts.uid,
      opts.gid,
      isDirTarget,
    );
    opts.tracker.addFile(rootInfo.size);
    const repoRel = path
      .relative(opts.repoRoot, resolvedRoot)
      .replace(/\\/g, '/');
    const mode = resolveExecutableMode(
      entryName,
      rootInfo.mode,
      repoRel,
      opts.executablePaths,
      opts.lifecycleExecutablePaths,
    );
    await streamFileEntry(
      pack,
      resolvedRoot,
      entryName,
      rootInfo.size,
      mode,
      opts.uid,
      opts.gid,
      fsOps,
    );
    return;
  }

  const relDirs = new Set<string>();
  const itemPaths = await collectDirEntries(
    resolvedRoot,
    resolvedRoot,
    relDirs,
    fsOps,
  );
  await emitMountDirectories(
    pack,
    mountPath,
    relDirs,
    opts.uid,
    opts.gid,
    true,
  );

  for (const fullPath of itemPaths) {
    const info = await fsOps.lstat(fullPath);
    const relPath = path.relative(resolvedRoot, fullPath).replace(/\\/g, '/');
    const entryName = prefixEntryPath(mountPath, relPath);
    if (info.isSymbolicLink()) {
      const target = await fsOps.readlink(fullPath);
      const safeLink = validateSymlinkTarget(
        resolvedRoot,
        fullPath,
        target,
        relPath,
      );
      opts.tracker.addFile(0);
      await addSymlinkEntry(pack, entryName, safeLink, opts.uid, opts.gid);
    } else if (info.isFile()) {
      opts.tracker.addFile(info.size);
      const repoRel = path
        .relative(opts.repoRoot, fullPath)
        .replace(/\\/g, '/');
      const mode = resolveExecutableMode(
        entryName,
        info.mode,
        repoRel,
        opts.executablePaths,
        opts.lifecycleExecutablePaths,
      );
      await streamFileEntry(
        pack,
        fullPath,
        entryName,
        info.size,
        mode,
        opts.uid,
        opts.gid,
        fsOps,
      );
    }
  }
}

export async function packInlineFiles(
  pack: tar.Pack,
  files: Readonly<Record<string, string>>,
  mountPath: string,
  opts: PackInlineOptions,
): Promise<void> {
  const fileNames = Object.keys(files).sort((a, b) => a.localeCompare(b));
  const relDirs = new Set<string>();
  for (const rel of fileNames) {
    const cleanRel = sanitizeRelativePath(rel);
    const parent = path.posix.dirname(cleanRel);
    if (parent !== '.') relDirs.add(parent);
  }
  await emitMountDirectories(
    pack,
    mountPath,
    relDirs,
    opts.uid,
    opts.gid,
    true,
  );

  for (const rel of fileNames) {
    const buf = Buffer.from(files[rel], 'utf8');
    opts.tracker.addFile(buf.byteLength);
    const entryName = prefixEntryPath(mountPath, rel);
    const mode = resolveExecutableMode(
      entryName,
      0o644,
      rel,
      new Set<string>(),
      opts.lifecycleExecutablePaths,
    );
    await new Promise<void>((resolve, reject) => {
      pack.entry(
        {
          name: entryName,
          size: buf.byteLength,
          mode,
          uid: opts.uid,
          gid: opts.gid,
        },
        buf,
        (error) => {
          if (error) reject(error);
          else resolve();
        },
      );
    });
  }
}

import { execFile } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { promisify } from 'node:util';
import { AppError, describeError } from '../../common/errors/app.error.js';
import type { SecretPayload } from '../../credentials/index.js';

const execFileAsync = promisify(execFile);

const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const FULL_SHA_REGEX = /^[0-9a-f]{40}$/i;

export type GitExecFn = (
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
) => Promise<{ stdout: string; stderr: string }>;

export interface GitCheckoutOptions {
  readonly ref?: string;
  readonly sparseSubpaths?: readonly string[];
  readonly credential?: SecretPayload;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export function assertHttpsGitUrl(rawUrl: string): void {
  if (rawUrl.trim().startsWith('-')) {
    throw new AppError('bad_request', `Invalid Git URI "${rawUrl}"`);
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError('bad_request', `Invalid Git URI "${rawUrl}"`);
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    throw new AppError(
      'bad_request',
      `Git asset URI must use https:// (got "${parsed.protocol}")`,
    );
  }
}

export function isFullCommitSha(ref?: string): boolean {
  return ref !== undefined && FULL_SHA_REGEX.test(ref);
}

function buildBasicAuthPair(credential?: SecretPayload): string | undefined {
  if (!credential) return undefined;
  if (credential.kind === 'token') return `oauth2:${credential.token}`;
  if (credential.kind === 'basic') {
    return `${credential.username}:${credential.password}`;
  }
  return undefined;
}

export function buildGitAuthEnv(credential?: SecretPayload): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const configs: Array<[string, string]> = [['core.autocrlf', 'false']];
  const pair = buildBasicAuthPair(credential);
  if (pair !== undefined) {
    const basic = Buffer.from(pair, 'utf8').toString('base64');
    configs.push(['http.extraHeader', `Authorization: Basic ${basic}`]);
  }
  env.GIT_CONFIG_COUNT = String(configs.length);
  configs.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env;
}

export function scrubGitSecrets(
  message: string,
  credential?: SecretPayload,
): string {
  if (!credential) return message;
  let scrubbed = message;
  const pair = buildBasicAuthPair(credential);
  if (pair) {
    const basic = Buffer.from(pair, 'utf8').toString('base64');
    scrubbed = scrubbed.split(basic).join('[REDACTED]');
  }
  if (credential.kind === 'token') {
    scrubbed = scrubbed.split(credential.token).join('[REDACTED]');
  } else if (credential.kind === 'basic') {
    scrubbed = scrubbed.split(credential.password).join('[REDACTED]');
  }
  return scrubbed;
}

export function createDefaultGitExec(timeoutMs: number): GitExecFn {
  return async (args, env, externalSignal) => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : timeoutSignal;
    const result = await execFileAsync('git', [...args], {
      env,
      signal,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
    });
    return { stdout: result.stdout, stderr: result.stderr };
  };
}

export function parseExecutablePaths(lsFilesOutput: string): Set<string> {
  const executables = new Set<string>();
  for (const entry of lsFilesOutput.split('\0')) {
    if (!entry.startsWith('100755 ')) continue;
    const tabIdx = entry.indexOf('\t');
    if (tabIdx > 0) executables.add(entry.slice(tabIdx + 1));
  }
  return executables;
}

function buildCloneArgs(
  repoUrl: string,
  ref: string | undefined,
  destDir: string,
  options: { partial?: boolean; noCheckout?: boolean } = {},
): string[] {
  const args = ['clone', '--depth', '1'];
  if (options.partial) args.push('--filter=blob:none');
  if (options.noCheckout) args.push('--no-checkout');
  if (ref) args.push('--branch', ref);
  args.push('--', repoUrl, destDir);
  return args;
}

function buildSparsePatterns(subpaths: readonly string[]): string[] {
  const patterns: string[] = [];
  for (const subpath of subpaths) {
    const clean = subpath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (clean) patterns.push(`/${clean}`, `/${clean}/**`);
  }
  return patterns;
}

async function configureSparseCheckout(
  runGit: GitExecFn,
  destDir: string,
  subpaths: readonly string[],
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<void> {
  const patterns = buildSparsePatterns(subpaths);
  await runGit(
    ['-C', destDir, 'sparse-checkout', 'set', '--no-cone', '--', ...patterns],
    env,
    signal,
  );
}

async function checkoutByCommitSha(
  runGit: GitExecFn,
  repoUrl: string,
  destDir: string,
  sha: string,
  sparseSubpaths: readonly string[] | undefined,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<void> {
  await runGit(['init', destDir], env, signal);
  await runGit(
    ['-C', destDir, 'remote', 'add', 'origin', '--', repoUrl],
    env,
    signal,
  );
  if (sparseSubpaths && sparseSubpaths.length > 0) {
    try {
      await runGit(
        [
          '-C',
          destDir,
          'fetch',
          '--depth',
          '1',
          '--filter=blob:none',
          'origin',
          sha,
        ],
        env,
        signal,
      );
    } catch {
      await runGit(
        ['-C', destDir, 'fetch', '--depth', '1', 'origin', sha],
        env,
        signal,
      );
    }
    await configureSparseCheckout(runGit, destDir, sparseSubpaths, env, signal);
  } else {
    await runGit(
      ['-C', destDir, 'fetch', '--depth', '1', 'origin', sha],
      env,
      signal,
    );
  }
  await runGit(['-C', destDir, 'checkout', 'FETCH_HEAD'], env, signal);
}

async function checkoutByBranchOrTag(
  runGit: GitExecFn,
  repoUrl: string,
  destDir: string,
  ref: string | undefined,
  sparseSubpaths: readonly string[] | undefined,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<void> {
  if (!sparseSubpaths || sparseSubpaths.length === 0) {
    await runGit(buildCloneArgs(repoUrl, ref, destDir), env, signal);
    return;
  }
  try {
    await runGit(
      buildCloneArgs(repoUrl, ref, destDir, {
        partial: true,
        noCheckout: true,
      }),
      env,
      signal,
    );
  } catch {
    await rm(destDir, { recursive: true, force: true });
    await mkdir(destDir, { recursive: true });
    await runGit(
      buildCloneArgs(repoUrl, ref, destDir, { noCheckout: true }),
      env,
      signal,
    );
  }
  await configureSparseCheckout(runGit, destDir, sparseSubpaths, env, signal);
  await runGit(['-C', destDir, 'checkout'], env, signal);
}

export async function checkoutGitRepo(
  runGit: GitExecFn,
  repoUrl: string,
  destDir: string,
  options: GitCheckoutOptions,
): Promise<ReadonlySet<string>> {
  assertHttpsGitUrl(repoUrl);
  const env = buildGitAuthEnv(options.credential);
  try {
    if (isFullCommitSha(options.ref)) {
      await checkoutByCommitSha(
        runGit,
        repoUrl,
        destDir,
        options.ref as string,
        options.sparseSubpaths,
        env,
        options.signal,
      );
    } else {
      await checkoutByBranchOrTag(
        runGit,
        repoUrl,
        destDir,
        options.ref,
        options.sparseSubpaths,
        env,
        options.signal,
      );
    }
    const lsResult = await runGit(
      ['-C', destDir, 'ls-files', '-s', '-z'],
      env,
      options.signal,
    );
    return parseExecutablePaths(lsResult.stdout);
  } catch (error: unknown) {
    if (error instanceof AppError) throw error;
    const reason = scrubGitSecrets(describeError(error), options.credential);
    throw new AppError(
      'bad_request',
      `Failed to clone git asset "${repoUrl}": ${reason}`,
    );
  }
}

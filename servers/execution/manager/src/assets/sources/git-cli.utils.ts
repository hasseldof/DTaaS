import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AppError, describeError } from '../../common/errors/app.error.js';
import { hasUrlCredentials } from '../../common/utils/url-credentials.js';
import type { SecretPayload } from '../../credentials/index.js';
import { AssetSourceUnavailableError } from '../assets.errors.js';

const execFileAsync = promisify(execFile);

const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const FULL_SHA_REGEX = /^[0-9a-f]{40}$/i;
const GIT_HTTP_STATUS_REGEX = /returned error: (\d{3})/i;
const GIT_TRANSIENT_FAILURE_REGEX =
  /could not resolve|failed to connect to|timed out after|rate limited by|rpc failed; curl|recv failure|send failure|early eof|remote end hung up/i;

export type GitExecFn = (
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
) => Promise<{ stdout: string; stderr: string }>;

export interface GitCheckoutOptions {
  readonly branch?: string;
  readonly tag?: string;
  readonly commit?: string;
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
  if (hasUrlCredentials(rawUrl)) {
    throw new AppError(
      'bad_request',
      'Git asset URI must not contain embedded credentials; use credentialRef',
    );
  }
}

export function resolveGitRefspec(options: {
  readonly branch?: string;
  readonly tag?: string;
  readonly commit?: string;
}): string {
  const selectors = [options.branch, options.tag, options.commit].filter(
    (v) => v !== undefined,
  );
  if (selectors.length > 1) {
    throw new AppError(
      'bad_request',
      'At most one of branch, tag, or commit may be specified for a Git source',
    );
  }
  if (options.branch) return `refs/heads/${options.branch}`;
  if (options.tag) return `refs/tags/${options.tag}`;
  if (options.commit) {
    if (!FULL_SHA_REGEX.test(options.commit)) {
      throw new AppError(
        'bad_request',
        `Invalid Git commit SHA "${options.commit}"`,
      );
    }
    return options.commit;
  }
  return 'HEAD';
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

// Git reports failures only as stderr text, so the curl and Git messages for network and server outages are matched.
function isTransientGitFailure(
  error: unknown,
  externalSignal?: AbortSignal,
): boolean {
  if ((error as { name?: unknown } | null)?.name === 'AbortError') {
    return !externalSignal?.aborted;
  }
  const message = describeError(error);
  const httpStatus = GIT_HTTP_STATUS_REGEX.exec(message)?.[1];
  if (httpStatus) return httpStatus === '429' || httpStatus.startsWith('5');
  return GIT_TRANSIENT_FAILURE_REGEX.test(message);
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

export async function checkoutGitRepo(
  runGit: GitExecFn,
  repoUrl: string,
  destDir: string,
  options: GitCheckoutOptions,
): Promise<ReadonlySet<string>> {
  assertHttpsGitUrl(repoUrl);
  const refspec = resolveGitRefspec(options);
  const env = buildGitAuthEnv(options.credential);
  try {
    await runGit(['init', destDir], env, options.signal);
    await runGit(
      ['-C', destDir, 'remote', 'add', 'origin', '--', repoUrl],
      env,
      options.signal,
    );

    const hasSparse =
      options.sparseSubpaths !== undefined && options.sparseSubpaths.length > 0;
    if (hasSparse) {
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
            refspec,
          ],
          env,
          options.signal,
        );
      } catch {
        await runGit(
          ['-C', destDir, 'fetch', '--depth', '1', 'origin', refspec],
          env,
          options.signal,
        );
      }
      await configureSparseCheckout(
        runGit,
        destDir,
        options.sparseSubpaths!,
        env,
        options.signal,
      );
    } else {
      await runGit(
        ['-C', destDir, 'fetch', '--depth', '1', 'origin', refspec],
        env,
        options.signal,
      );
    }

    await runGit(
      ['-C', destDir, 'checkout', 'FETCH_HEAD'],
      env,
      options.signal,
    );
    const lsResult = await runGit(
      ['-C', destDir, 'ls-files', '-s', '-z'],
      env,
      options.signal,
    );
    return parseExecutablePaths(lsResult.stdout);
  } catch (error: unknown) {
    if (error instanceof AppError) throw error;
    const reason = scrubGitSecrets(describeError(error), options.credential);
    const message = `Failed to clone git asset "${repoUrl}": ${reason}`;
    if (isTransientGitFailure(error, options.signal)) {
      throw new AssetSourceUnavailableError(message);
    }
    throw new AppError('bad_request', message);
  }
}

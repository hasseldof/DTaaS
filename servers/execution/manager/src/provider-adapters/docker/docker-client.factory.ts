import { Inject, Injectable } from '@nestjs/common';
import Dockerode from 'dockerode';
import { AppError, describeError } from '../../common/errors/app.error.js';
import { normalizeRegistryHost } from '../../common/utils/host-normalizer.js';
import { CONFIG_SERVICE, type IConfig } from '../../config/config.interface.js';
import type { SecretPayload } from '../../credentials/index.js';
import type { DockerProviderConfig } from '../../provider-registry/index.js';
import type {
  BuiltContainerCreateOptions,
  BuiltNetworkCreateOptions,
} from './docker-container.builder.js';
import { demuxDockerStream } from './docker-log-demuxer.js';

export interface IDockerContainerInspect {
  readonly Id: string;
  readonly State: {
    readonly Status: string;
    readonly Running: boolean;
    readonly ExitCode: number;
    readonly OOMKilled?: boolean;
    readonly Error?: string;
  };
}

export interface IDockerExecInspect {
  readonly Running: boolean;
  readonly ExitCode: number;
}

export interface IDockerExec {
  readonly id: string;
  startAndDrain(stdinPayload?: Buffer, signal?: AbortSignal): Promise<string>;
  inspect(): Promise<IDockerExecInspect>;
}

export interface IDockerContainer {
  readonly id: string;
  inspect(): Promise<IDockerContainerInspect>;
  putArchive(
    archive: NodeJS.ReadableStream,
    path: string,
    signal?: AbortSignal,
  ): Promise<void>;
  start(): Promise<void>;
  exec(options: {
    readonly Cmd: string[];
    readonly AttachStdin?: boolean;
    readonly AttachStdout?: boolean;
    readonly AttachStderr?: boolean;
    readonly Tty?: boolean;
  }): Promise<IDockerExec>;
  logs(sinceSeconds: number): Promise<Buffer>;
  stop(options: { readonly t: number }): Promise<void>;
  remove(options: {
    readonly force: boolean;
    readonly v: boolean;
  }): Promise<void>;
}

export interface IDockerNetwork {
  inspect(): Promise<unknown>;
  remove(): Promise<void>;
}

export interface IDockerContainerSummary {
  readonly Id: string;
}

export interface IDockerNetworkSummary {
  readonly Id: string;
  readonly Name: string;
}

export interface RegistryAuthConfig {
  readonly username: string;
  readonly password: string;
  readonly serveraddress: string;
}

export interface IDockerClient {
  ping(signal?: AbortSignal): Promise<void>;
  imageExists(image: string): Promise<boolean>;
  pullImage(
    image: string,
    auth?: RegistryAuthConfig,
    signal?: AbortSignal,
  ): Promise<void>;
  createNetwork(options: BuiltNetworkCreateOptions): Promise<IDockerNetwork>;
  getNetwork(nameOrId: string): IDockerNetwork;
  listNetworks(labels: readonly string[]): Promise<IDockerNetworkSummary[]>;
  createContainer(
    options: BuiltContainerCreateOptions,
  ): Promise<IDockerContainer>;
  getContainer(nameOrId: string): IDockerContainer;
  listContainers(labels: readonly string[]): Promise<IDockerContainerSummary[]>;
  getExec(execId: string): { inspect(): Promise<IDockerExecInspect> };
}

export interface IDockerClientFactory {
  createClient(
    config: DockerProviderConfig,
    providerCred?: SecretPayload,
  ): IDockerClient;
}

function readExecStream(
  duplex: NodeJS.ReadWriteStream,
  stdinPayload?: Buffer,
  signal?: AbortSignal,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;

    const finish = (err?: unknown): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (err !== undefined) {
        reject(err instanceof Error ? err : new Error(describeError(err)));
      } else {
        if ('end' in duplex && typeof duplex.end === 'function') {
          duplex.end();
        }
        resolve(Buffer.concat(chunks));
      }
    };

    const onAbort = (): void => {
      if ('destroy' in duplex && typeof duplex.destroy === 'function') {
        duplex.destroy(signal?.reason as Error | undefined);
      }
      const err = new Error('Docker exec aborted');
      err.name = 'AbortError';
      finish(err);
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    duplex.on('data', (chunk: unknown) => {
      if (Buffer.isBuffer(chunk)) chunks.push(chunk);
      else if (typeof chunk === 'string')
        chunks.push(Buffer.from(chunk, 'utf8'));
    });
    duplex.on('error', finish);
    duplex.on('end', () => finish());
    duplex.on('close', () => finish());

    if (stdinPayload !== undefined) {
      duplex.write(stdinPayload);
    }
  });
}

function wrapContainer(container: Dockerode.Container): IDockerContainer {
  return {
    id: container.id,
    inspect: () => container.inspect(),
    putArchive: async (archive, targetPath, signal) => {
      await container.putArchive(archive, {
        path: targetPath,
        abortSignal: signal,
      });
    },
    start: async () => {
      await container.start();
    },
    exec: async (options) => {
      const execInstance = await container.exec(options);
      return {
        id: execInstance.id,
        inspect: async () => {
          const info = await execInstance.inspect();
          return {
            Running: info.Running,
            ExitCode: info.ExitCode ?? -1,
          };
        },
        startAndDrain: async (stdinPayload, signal) => {
          const stream = await execInstance.start({
            hijack: stdinPayload !== undefined,
            stdin: stdinPayload !== undefined,
          });
          const raw = await readExecStream(stream, stdinPayload, signal);
          return demuxDockerStream(raw);
        },
      };
    },
    logs: async (sinceSeconds) => {
      const raw = (await container.logs({
        stdout: true,
        stderr: true,
        timestamps: true,
        since: sinceSeconds,
        follow: false,
      })) as unknown;
      if (Buffer.isBuffer(raw)) return raw;
      if (typeof raw === 'string') return Buffer.from(raw, 'utf8');
      return Buffer.alloc(0);
    },
    stop: async (options) => {
      await container.stop(options);
    },
    remove: async (options) => {
      await container.remove(options);
    },
  };
}

function wrapDockerode(docker: Dockerode): IDockerClient {
  return {
    ping: async (signal) => {
      signal?.throwIfAborted();
      await docker.ping();
    },
    imageExists: async (image) => {
      try {
        await docker.getImage(image).inspect();
        return true;
      } catch (error: unknown) {
        if (getDockerStatusCode(error) === 404) return false;
        throw error;
      }
    },
    pullImage: (image, auth, signal) =>
      new Promise((resolve, reject) => {
        if (signal?.aborted) {
          const abortErr = new Error('Docker pull aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
          return;
        }
        const opts = auth ? { authconfig: auth } : {};
        docker.pull(image, opts, (pullErr, stream) => {
          if (pullErr || !stream) {
            reject(pullErr ?? new Error('Docker pull returned no stream'));
            return;
          }
          const onAbort = (): void => {
            if ('destroy' in stream && typeof stream.destroy === 'function') {
              stream.destroy();
            }
            const abortErr = new Error('Docker pull aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener('abort', onAbort, { once: true });
          docker.modem.followProgress(stream, (progressErr, output) => {
            signal?.removeEventListener('abort', onAbort);
            if (progressErr) {
              reject(progressErr);
              return;
            }
            const failure = Array.isArray(output)
              ? (
                  output as Array<{
                    error?: string;
                    errorDetail?: { message?: string };
                  }>
                ).find((item) => item.error || item.errorDetail?.message)
              : undefined;
            if (failure) {
              reject(
                new Error(
                  failure.errorDetail?.message ??
                    failure.error ??
                    `Failed to pull image "${image}"`,
                ),
              );
              return;
            }
            resolve();
          });
        });
      }),
    createNetwork: async (options) => {
      const net = await docker.createNetwork(options);
      return {
        inspect: () => net.inspect(),
        remove: () => net.remove(),
      };
    },
    getNetwork: (nameOrId) => {
      const net = docker.getNetwork(nameOrId);
      return {
        inspect: () => net.inspect(),
        remove: () => net.remove(),
      };
    },
    listNetworks: async (labels) => {
      const list = await docker.listNetworks({
        filters: { label: [...labels] },
      });
      return list.map((n) => ({ Id: n.Id, Name: n.Name }));
    },
    createContainer: async (options) => {
      const container = await docker.createContainer(options);
      return wrapContainer(container);
    },
    getContainer: (nameOrId) => wrapContainer(docker.getContainer(nameOrId)),
    listContainers: async (labels) => {
      const list = await docker.listContainers({
        all: true,
        filters: { label: [...labels] },
      });
      return list.map((c) => ({ Id: c.Id }));
    },
    getExec: (execId) => {
      const execInstance = docker.getExec(execId);
      return {
        inspect: async () => {
          const info = await execInstance.inspect();
          return {
            Running: info.Running,
            ExitCode: info.ExitCode ?? -1,
          };
        },
      };
    },
  };
}

export function getDockerStatusCode(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { statusCode?: unknown }).statusCode;
    if (typeof code === 'number') return code;
  }
  return undefined;
}

export function toRegistryAuthConfig(
  image: string,
  cred?: SecretPayload,
): RegistryAuthConfig | undefined {
  if (!cred) return undefined;
  const serveraddress = normalizeRegistryHost(image);
  if (cred.kind === 'basic') {
    return { username: cred.username, password: cred.password, serveraddress };
  }
  if (cred.kind === 'token') {
    return { username: 'oauth2', password: cred.token, serveraddress };
  }
  return undefined;
}

@Injectable()
export default class DockerClientFactory implements IDockerClientFactory {
  private readonly defaultTimeoutMs: number;

  constructor(@Inject(CONFIG_SERVICE) config: IConfig) {
    this.defaultTimeoutMs = Math.max(
      15_000,
      config.getExecutions().observeTimeoutSec * 1000,
    );
  }

  createClient(
    config: DockerProviderConfig,
    providerCred?: SecretPayload,
  ): IDockerClient {
    let parsed: URL;
    try {
      parsed = new URL(config.url);
    } catch {
      throw new AppError(
        'bad_request',
        `Invalid Docker host URL "${config.url}"`,
      );
    }

    if (
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'tcp:'
    ) {
      throw new AppError(
        'bad_request',
        `Unsupported Docker URL protocol "${parsed.protocol}"`,
      );
    }

    if (providerCred && providerCred.kind !== 'tls_client_cert') {
      throw new AppError(
        'bad_request',
        `Docker compute provider credential must use tls_client_cert (got "${providerCred.kind}")`,
      );
    }

    const useTls =
      parsed.protocol === 'https:' || providerCred?.kind === 'tls_client_cert';
    const port = parsed.port ? Number(parsed.port) : useTls ? 2376 : 2375;

    const docker = new Dockerode({
      protocol: useTls ? 'https' : 'http',
      host: parsed.hostname,
      port,
      timeout: this.defaultTimeoutMs,
      ...(providerCred?.kind === 'tls_client_cert'
        ? {
            ...(providerCred.ca ? { ca: providerCred.ca } : {}),
            cert: providerCred.cert,
            key: providerCred.key,
          }
        : {}),
    });

    return wrapDockerode(docker);
  }
}

import { Inject, Injectable } from '@nestjs/common';
import { ASSETS_STAGER, type IAssetStager } from '../../assets/index.js';
import { describeError } from '../../common/errors/app.error.js';
import { getStagedAssets } from '../../dt-configuration/index.js';
import type { DockerProviderConfig } from '../../provider-registry/index.js';
import type { IComputeProviderAdapter } from '../interfaces/compute-provider-adapter.interface.js';
import { DOCKER_CLIENT_FACTORY } from '../provider-adapters.tokens.js';
import type {
  ObservationResult,
  ObservedEndReason,
  ProviderCapabilities,
  ProviderObserveContext,
  ProviderReleaseContext,
  ProviderScriptContext,
  ProviderStartContext,
  ProviderStartResult,
  ProviderStopContext,
  ReleaseResult,
  ScriptRunResult,
  StopResult,
} from '../provider-adapters.types.js';
import {
  buildRuntimeConfigBundle,
  collectLifecycleExecutablePaths,
  hasRuntimeConfigData,
} from '../runtime-config.builder.js';
import {
  getDockerStatusCode,
  type IDockerClient,
  type IDockerClientFactory,
  type IDockerContainer,
  toRegistryAuthConfig,
} from './docker-client.factory.js';
import {
  buildContainerCreateOptions,
  buildNetworkCreateOptions,
  executionContainerName,
  parseNonRootUser,
  resolveWorkingDir,
} from './docker-container.builder.js';
import {
  cursorToSinceSeconds,
  demuxDockerStream,
  extractNewTimestampedLogs,
} from './docker-log-demuxer.js';
import {
  buildRuntimeBundleTar,
  deliverRuntimeBundleTmpfs,
  hasReadyMarker,
} from './docker-tmpfs-delivery.js';

const UNREACHABLE_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'ETIMEDOUT',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  );
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    const cause = (error as { cause?: unknown }).cause;
    if (cause) return getErrorCode(cause);
  }
  return undefined;
}

export function isDockerUnreachableError(error: unknown): boolean {
  const status = getDockerStatusCode(error);
  if (status === 502 || status === 503 || status === 504) return true;
  const code = getErrorCode(error);
  if (code && UNREACHABLE_ERROR_CODES.has(code)) return true;
  const msg = describeError(error).toLowerCase();
  return (
    msg.includes('socket hang up') ||
    msg.includes('econnrefused') ||
    msg.includes('etimedout') ||
    msg.includes('enotfound') ||
    msg.includes('timeout')
  );
}

function isDockerAuthError(error: unknown): boolean {
  const status = getDockerStatusCode(error);
  if (status === 401 || status === 403) return true;
  const code = getErrorCode(error);
  return (
    code === 'ERR_TLS_CERT_ALTNAME_INVALID' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
  );
}

@Injectable()
export default class DockerComputeProviderAdapter implements IComputeProviderAdapter {
  readonly kind = 'docker' as const;
  readonly capabilities: ProviderCapabilities = {
    supportsContinuous: true,
    supportsLifecycleScripts: true,
    supportsResourceLimits: true,
  };

  constructor(
    @Inject(DOCKER_CLIENT_FACTORY)
    private readonly clientFactory: IDockerClientFactory,
    @Inject(ASSETS_STAGER) private readonly assetStager: IAssetStager,
  ) {}

  async start(ctx: ProviderStartContext): Promise<ProviderStartResult> {
    const dockerCfg = ctx.snapshot.config as DockerProviderConfig;
    const providerCred = ctx.secrets['compute_provider'];
    if (providerCred && providerCred.kind !== 'tls_client_cert') {
      return {
        outcome: 'failed',
        reason: 'compute_provider_credential_unavailable',
        detail: `Docker provider requires tls_client_cert credential, got "${providerCred.kind}"`,
      };
    }

    const client = this.clientFactory.createClient(dockerCfg, providerCred);
    const runtimeImage = ctx.config.infrastructure.image;

    try {
      await client.ping(ctx.signal);
      await this.ensureImage(
        client,
        runtimeImage,
        ctx.secrets['image_registry'],
        ctx.signal,
      );
    } catch (error: unknown) {
      if (isAbortError(error, ctx.signal)) throw error;
      if (isDockerAuthError(error)) {
        return {
          outcome: 'failed',
          reason: 'compute_provider_credential_unavailable',
          detail: describeError(error),
        };
      }
      if (isDockerUnreachableError(error)) {
        return { outcome: 'unreachable', detail: describeError(error) };
      }
      return {
        outcome: 'failed',
        reason: 'start_failed',
        detail: describeError(error),
      };
    }

    try {
      const containerName = executionContainerName(ctx.executionId);
      const existing = await this.inspectContainerIfExists(
        client,
        containerName,
      );

      if (existing) {
        const recovered = await this.handleExistingContainer(
          client,
          existing.container,
          existing.status,
          existing.running,
          ctx,
        );
        if (recovered) return recovered;
      }

      await ctx.markAttemptedMutation();

      const netOpts = buildNetworkCreateOptions(ctx.executionId, ctx.config);
      await this.ensureResourceRecorded(ctx, 'DOCKER_NETWORK', netOpts.Name);
      await this.ensureNetwork(client, netOpts);

      const containerOpts = buildContainerCreateOptions(
        ctx.executionId,
        ctx.config,
        ctx.snapshot,
      );
      await this.ensureResourceRecorded(
        ctx,
        'DOCKER_CONTAINER',
        containerOpts.name,
      );

      const container = await client.createContainer(containerOpts);
      const { uid, gid } = parseNonRootUser(dockerCfg.defaultUser);

      const stagedAssets = getStagedAssets(ctx.config);
      if (stagedAssets.length > 0) {
        const workingDir = resolveWorkingDir(ctx.config);
        const lifecyclePaths = collectLifecycleExecutablePaths(
          ctx.config,
          workingDir,
        );
        await this.assetStager.stageAll(
          stagedAssets,
          ctx.secrets,
          (archive) => container.putArchive(archive, '/'),
          {
            uid,
            gid,
            lifecycleExecutablePaths: lifecyclePaths,
            signal: ctx.signal,
          },
        );
      }

      await container.start();

      if (hasRuntimeConfigData(ctx.config)) {
        await this.deliverRuntimeBundle(container, ctx, uid, gid);
      }

      return { outcome: 'started', phase: 'running' };
    } catch (error: unknown) {
      if (isAbortError(error, ctx.signal)) throw error;
      if (isDockerAuthError(error)) {
        return {
          outcome: 'failed',
          reason: 'compute_provider_credential_unavailable',
          detail: describeError(error),
        };
      }
      if (isDockerUnreachableError(error)) {
        return { outcome: 'unreachable', detail: describeError(error) };
      }
      return {
        outcome: 'failed',
        reason: 'start_failed',
        detail: describeError(error),
      };
    }
  }

  async observe(ctx: ProviderObserveContext): Promise<ObservationResult> {
    const dockerCfg = ctx.snapshot.config as DockerProviderConfig;
    const client = this.clientFactory.createClient(
      dockerCfg,
      ctx.secrets['compute_provider'],
    );

    try {
      const activeHandles: string[] = [];
      for (const execId of ctx.unconfirmedScriptHandles) {
        const stillRunning = await this.isExecRunning(client, execId);
        if (stillRunning) activeHandles.push(execId);
      }

      const containerHandle = ctx.resources.find(
        (r) => r.kind === 'DOCKER_CONTAINER',
      )?.platformHandle;

      if (!containerHandle) {
        await client.ping(ctx.signal);
        return {
          isReachable: true,
          observedStatus: 'pending',
          outputChunks: [],
          updatedLogCursor: ctx.logCursor,
          activeLifecycleScriptHandles: activeHandles,
        };
      }

      const container = client.getContainer(containerHandle);
      let inspect: Awaited<ReturnType<IDockerContainer['inspect']>>;
      try {
        inspect = await container.inspect();
      } catch (error: unknown) {
        if (getDockerStatusCode(error) === 404) {
          return {
            isReachable: true,
            observedStatus: 'gone',
            endReason: 'environment_gone',
            platformDetail: 'Docker container is missing (removed externally)',
            outputChunks: [],
            updatedLogCursor: ctx.logCursor,
            activeLifecycleScriptHandles: activeHandles,
          };
        }
        throw error;
      }

      const since = cursorToSinceSeconds(ctx.logCursor ?? undefined);
      const rawBuf = await container.logs(since);
      const sliced = extractNewTimestampedLogs(
        demuxDockerStream(rawBuf),
        ctx.logCursor ?? undefined,
      );
      const outputChunks =
        sliced.output.length > 0
          ? [{ source: 'execute', content: sliced.output }]
          : [];
      const updatedLogCursor = sliced.nextCursor ?? ctx.logCursor;

      if (inspect.State.Running) {
        return {
          isReachable: true,
          observedStatus: 'running',
          outputChunks,
          updatedLogCursor,
          activeLifecycleScriptHandles: activeHandles,
        };
      }

      if (inspect.State.Status === 'created') {
        return {
          isReachable: true,
          observedStatus: 'pending',
          outputChunks,
          updatedLogCursor,
          activeLifecycleScriptHandles: activeHandles,
        };
      }

      const exitCode = inspect.State.ExitCode;
      let endReason: ObservedEndReason;
      if (inspect.State.OOMKilled) {
        endReason = 'out_of_memory';
      } else if (ctx.config.manifest.mode === 'continuous') {
        endReason = 'continuous_ended';
      } else {
        endReason = exitCode === 0 ? 'exited' : 'exited_nonzero';
      }

      return {
        isReachable: true,
        observedStatus: 'ended',
        exitCode,
        endReason,
        platformDetail: inspect.State.Error || undefined,
        outputChunks,
        updatedLogCursor,
        activeLifecycleScriptHandles: activeHandles,
      };
    } catch (error: unknown) {
      if (isAbortError(error, ctx.signal)) throw error;
      if (isDockerAuthError(error)) {
        return {
          isReachable: false,
          failureReason: 'compute_provider_credential_unavailable',
          platformDetail: describeError(error),
          permanent: true,
        };
      }
      if (isDockerUnreachableError(error)) {
        return {
          isReachable: false,
          failureReason: 'unreachable',
          platformDetail: describeError(error),
          permanent: false,
        };
      }
      return {
        isReachable: false,
        failureReason: 'unreachable',
        platformDetail: describeError(error),
        permanent: false,
      };
    }
  }

  async runScript(ctx: ProviderScriptContext): Promise<ScriptRunResult> {
    const containerHandle = ctx.resources.find(
      (r) => r.kind === 'DOCKER_CONTAINER',
    )?.platformHandle;
    if (!containerHandle) {
      return {
        outcome: 'failed',
        reason: 'start_failed',
        detail: 'No container resource recorded for lifecycle script',
      };
    }

    const dockerCfg = ctx.snapshot.config as DockerProviderConfig;
    const client = this.clientFactory.createClient(
      dockerCfg,
      ctx.secrets['compute_provider'],
    );
    const container = client.getContainer(containerHandle);

    try {
      const exec = await container.exec({
        Cmd: [...ctx.command],
        AttachStdout: true,
        AttachStderr: true,
        Tty: false,
      });
      await ctx.recordScriptHandle(exec.id);
      const output = await exec.startAndDrain(undefined, ctx.signal);
      const inspected = await exec.inspect();
      return {
        outcome: 'completed',
        exitCode: inspected.ExitCode,
        output,
      };
    } catch (error: unknown) {
      if (isAbortError(error, ctx.signal)) throw error;
      if (isDockerAuthError(error)) {
        return {
          outcome: 'failed',
          reason: 'compute_provider_credential_unavailable',
          detail: describeError(error),
        };
      }
      if (isDockerUnreachableError(error)) {
        return { outcome: 'unreachable', detail: describeError(error) };
      }
      return {
        outcome: 'failed',
        reason: 'start_failed',
        detail: describeError(error),
      };
    }
  }

  async stop(ctx: ProviderStopContext): Promise<StopResult> {
    const containerHandle = ctx.resources.find(
      (r) => r.kind === 'DOCKER_CONTAINER',
    )?.platformHandle;
    if (!containerHandle) {
      return { outcome: 'stopped' };
    }

    const dockerCfg = ctx.snapshot.config as DockerProviderConfig;
    const client = this.clientFactory.createClient(
      dockerCfg,
      ctx.secrets['compute_provider'],
    );

    try {
      await client
        .getContainer(containerHandle)
        .stop({ t: ctx.stopTimeoutSec });
      return { outcome: 'stopped' };
    } catch (error: unknown) {
      if (isAbortError(error, ctx.signal)) throw error;
      const status = getDockerStatusCode(error);
      if (status === 304 || status === 404) {
        return { outcome: 'stopped' };
      }
      if (isDockerAuthError(error)) {
        return {
          outcome: 'failed',
          reason: 'compute_provider_credential_unavailable',
          detail: describeError(error),
        };
      }
      if (isDockerUnreachableError(error)) {
        return { outcome: 'unreachable', detail: describeError(error) };
      }
      return {
        outcome: 'failed',
        reason: 'release_failed',
        detail: describeError(error),
      };
    }
  }

  async release(ctx: ProviderReleaseContext): Promise<ReleaseResult> {
    const dockerCfg = ctx.snapshot.config as DockerProviderConfig;
    const client = this.clientFactory.createClient(
      dockerCfg,
      ctx.secrets['compute_provider'],
    );
    const labelFilter = [`dtaas.execution-id=${ctx.executionId}`];
    const releasedHandles: string[] = [];

    try {
      const containers = await client.listContainers(labelFilter);
      const containerIds = new Set<string>(containers.map((c) => c.Id));
      for (const ref of ctx.resources) {
        if (ref.kind === 'DOCKER_CONTAINER')
          containerIds.add(ref.platformHandle);
      }

      for (const id of containerIds) {
        try {
          await client.getContainer(id).remove({ force: true, v: true });
        } catch (error: unknown) {
          if (getDockerStatusCode(error) !== 404) throw error;
        }
        releasedHandles.push(id);
      }

      const networks = await client.listNetworks(labelFilter);
      const networkIds = new Set<string>(networks.map((n) => n.Name || n.Id));
      for (const ref of ctx.resources) {
        if (ref.kind === 'DOCKER_NETWORK') networkIds.add(ref.platformHandle);
      }

      for (const net of networkIds) {
        try {
          await client.getNetwork(net).remove();
        } catch (error: unknown) {
          if (getDockerStatusCode(error) !== 404) throw error;
        }
        releasedHandles.push(net);
      }

      return { outcome: 'released', releasedHandles };
    } catch (error: unknown) {
      if (isAbortError(error, ctx.signal)) throw error;
      if (isDockerAuthError(error)) {
        return {
          outcome: 'failed',
          reason: 'compute_provider_credential_unavailable',
          detail: describeError(error),
        };
      }
      if (isDockerUnreachableError(error)) {
        return { outcome: 'unreachable', detail: describeError(error) };
      }
      return {
        outcome: 'failed',
        reason: 'release_failed',
        detail: describeError(error),
      };
    }
  }

  private async ensureImage(
    client: IDockerClient,
    image: string,
    imageCred: ProviderStartContext['secrets'][string] | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    if (await client.imageExists(image)) return;
    await client.pullImage(
      image,
      toRegistryAuthConfig(image, imageCred),
      signal,
    );
  }

  private async inspectContainerIfExists(
    client: IDockerClient,
    name: string,
  ): Promise<
    | { container: IDockerContainer; status: string; running: boolean }
    | undefined
  > {
    const container = client.getContainer(name);
    try {
      const info = await container.inspect();
      return {
        container,
        status: info.State.Status,
        running: info.State.Running,
      };
    } catch (error: unknown) {
      if (getDockerStatusCode(error) === 404) return undefined;
      throw error;
    }
  }

  private async handleExistingContainer(
    _client: IDockerClient,
    container: IDockerContainer,
    status: string,
    running: boolean,
    ctx: ProviderStartContext,
  ): Promise<ProviderStartResult | undefined> {
    const netOpts = buildNetworkCreateOptions(ctx.executionId, ctx.config);
    const containerName = executionContainerName(ctx.executionId);
    if (running) {
      await ctx.markAttemptedMutation();
      await this.ensureResourceRecorded(ctx, 'DOCKER_NETWORK', netOpts.Name);
      await this.ensureResourceRecorded(ctx, 'DOCKER_CONTAINER', containerName);
      if (hasRuntimeConfigData(ctx.config)) {
        const ready = await hasReadyMarker(container, ctx.signal);
        if (!ready) {
          const dockerCfg = ctx.snapshot.config as DockerProviderConfig;
          const { uid, gid } = parseNonRootUser(dockerCfg.defaultUser);
          await this.deliverRuntimeBundle(container, ctx, uid, gid);
        }
      }
      return { outcome: 'started', phase: 'running' };
    }
    if (status === 'exited' || status === 'dead') {
      await ctx.markAttemptedMutation();
      await this.ensureResourceRecorded(ctx, 'DOCKER_NETWORK', netOpts.Name);
      await this.ensureResourceRecorded(ctx, 'DOCKER_CONTAINER', containerName);
      return { outcome: 'started', phase: 'running' };
    }
    // Container exists in 'created' state from pre-start crash: remove & recreate
    await container.remove({ force: true, v: true }).catch(() => {});
    return undefined;
  }

  private async ensureNetwork(
    client: IDockerClient,
    options: ReturnType<typeof buildNetworkCreateOptions>,
  ): Promise<void> {
    try {
      await client.getNetwork(options.Name).inspect();
    } catch (error: unknown) {
      if (getDockerStatusCode(error) !== 404) throw error;
      try {
        await client.createNetwork(options);
      } catch (createErr: unknown) {
        if (getDockerStatusCode(createErr) !== 409) throw createErr;
      }
    }
  }

  private async deliverRuntimeBundle(
    container: IDockerContainer,
    ctx: ProviderStartContext,
    uid: number,
    gid: number,
  ): Promise<void> {
    const bundle = buildRuntimeBundle(ctx);
    const tarBuf = await buildRuntimeBundleTar(bundle, uid, gid);
    await deliverRuntimeBundleTmpfs(container, tarBuf, ctx.signal);
  }

  private async ensureResourceRecorded(
    ctx: ProviderStartContext,
    kind: 'DOCKER_CONTAINER' | 'DOCKER_NETWORK',
    handle: string,
  ): Promise<void> {
    const already = ctx.resources.some(
      (r) => r.kind === kind && r.platformHandle === handle,
    );
    if (!already) {
      await ctx.recordResource(kind, handle);
    }
  }

  private async isExecRunning(
    client: IDockerClient,
    execId: string,
  ): Promise<boolean> {
    try {
      const info = await client.getExec(execId).inspect();
      return info.Running;
    } catch (error: unknown) {
      if (getDockerStatusCode(error) === 404) return false;
      throw error;
    }
  }
}

function buildRuntimeBundle(ctx: ProviderStartContext): string {
  return JSON.stringify(
    buildRuntimeConfigBundle(ctx.executionId, ctx.config, ctx.secrets),
  );
}

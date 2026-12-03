import { Inject, Injectable } from '@nestjs/common';
import { describeError } from '../../common/errors/app.error.js';
import { CONFIG_SERVICE, type IConfig } from '../../config/config.interface.js';
import type { GitLabProviderConfig } from '../../provider-registry/index.js';
import type { IComputeProviderAdapter } from '../interfaces/compute-provider-adapter.interface.js';
import { GITLAB_CLIENT } from '../provider-adapters.tokens.js';
import type {
  ObservationOutputChunk,
  ObservationResult,
  ObservedEndReason,
  ProviderCapabilities,
  ProviderObserveContext,
  ProviderReleaseContext,
  ProviderStartContext,
  ProviderStartResult,
  ProviderStopContext,
  ReleaseResult,
  StopResult,
} from '../provider-adapters.types.js';
import { buildRuntimeConfigBundle } from '../runtime-config.builder.js';
import {
  type GitLabConnection,
  GitLabHttpError,
  type GitLabJobResponse,
  type GitLabPipelineResponse,
  GitLabTransportError,
  type GitLabVariableInput,
  type IGitLabClient,
} from './gitlab.client.js';

const TERMINAL_PIPELINE_STATUSES = new Set([
  'success',
  'failed',
  'canceled',
  'skipped',
  'manual',
]);
const PRE_RUN_JOB_STATUSES = new Set([
  'created',
  'waiting_for_resource',
  'preparing',
  'pending',
]);
const CANCEL_POLL_INTERVAL_MS = 250;

interface ParsedPipelineHandle {
  readonly project: string;
  readonly pipelineId: number;
}

interface GitLabTraceCursor {
  readonly jobs: Record<string, number>;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  );
}

function formatPipelineHandle(project: string, pipelineId: number): string {
  return `${project}:${pipelineId}`;
}

function parsePipelineHandle(handle: string): ParsedPipelineHandle | undefined {
  const sep = handle.lastIndexOf(':');
  if (sep <= 0) return undefined;
  const project = handle.slice(0, sep);
  const pipelineId = Number(handle.slice(sep + 1));
  if (!Number.isInteger(pipelineId) || pipelineId <= 0) return undefined;
  return { project, pipelineId };
}

function parseTraceCursor(raw?: string | null): GitLabTraceCursor {
  if (!raw) return { jobs: {} };
  try {
    const parsed = JSON.parse(raw) as { jobs?: Record<string, unknown> };
    const jobs: Record<string, number> = {};
    if (parsed && typeof parsed.jobs === 'object' && parsed.jobs !== null) {
      for (const [k, v] of Object.entries(parsed.jobs)) {
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
          jobs[k] = v;
        }
      }
    }
    return { jobs };
  } catch {
    return { jobs: {} };
  }
}

function resolveGitLabConnection(
  config: GitLabProviderConfig,
  secrets: ProviderStartContext['secrets'],
): GitLabConnection | undefined {
  const cred = secrets['compute_provider'];
  if (!cred || cred.kind !== 'token') return undefined;
  return { baseUrl: config.url, token: cred.token };
}

function classifyFailure<
  TAuth extends 'compute_provider_credential_unavailable',
  TPerm extends string,
>(
  error: unknown,
  permReason: TPerm,
):
  | { readonly kind: 'unreachable'; readonly detail: string }
  | {
      readonly kind: 'failed';
      readonly reason: TAuth | TPerm;
      readonly detail: string;
    } {
  if (error instanceof GitLabTransportError) {
    return { kind: 'unreachable', detail: error.message };
  }
  if (error instanceof GitLabHttpError) {
    if (error.isTransient) {
      return { kind: 'unreachable', detail: error.message };
    }
    if (error.status === 401 || error.status === 403) {
      return {
        kind: 'failed',
        reason: 'compute_provider_credential_unavailable' as TAuth,
        detail: error.message,
      };
    }
    return { kind: 'failed', reason: permReason, detail: error.message };
  }
  return { kind: 'unreachable', detail: describeError(error) };
}

async function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    const err = new Error('Delay aborted');
    err.name = 'AbortError';
    throw err;
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      const err = new Error('Delay aborted');
      err.name = 'AbortError';
      reject(err);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

@Injectable()
export default class GitLabComputeProviderAdapter implements IComputeProviderAdapter {
  readonly kind = 'gitlab' as const;
  readonly capabilities: ProviderCapabilities = {
    supportsContinuous: false,
    supportsLifecycleScripts: false,
    supportsResourceLimits: false,
  };

  private readonly clockSkewMs: number;

  constructor(
    @Inject(GITLAB_CLIENT) private readonly gitlab: IGitLabClient,
    @Inject(CONFIG_SERVICE) config: IConfig,
  ) {
    this.clockSkewMs = config.getExecutions().gitlabClockSkewSec * 1000;
  }

  async start(ctx: ProviderStartContext): Promise<ProviderStartResult> {
    const glConfig = ctx.snapshot.config as GitLabProviderConfig;
    const conn = resolveGitLabConnection(glConfig, ctx.secrets);
    if (!conn) {
      return {
        outcome: 'failed',
        reason: 'compute_provider_credential_unavailable',
        detail: 'GitLab compute provider requires a token credential',
      };
    }

    const existing = ctx.resources.find((r) => r.kind === 'GITLAB_PIPELINE');
    if (existing) {
      return { outcome: 'started', phase: 'pending' };
    }

    const since = new Date(ctx.firstAttemptAt.getTime() - this.clockSkewMs);

    try {
      if (ctx.priorAttemptedMutation) {
        const found = await this.gitlab.findPipelinesByExecutionId(
          conn,
          glConfig.project,
          ctx.executionId,
          since,
          ctx.signal,
        );
        if (found.length === 0) {
          return {
            outcome: 'unreachable',
            detail:
              'Prior pipeline trigger attempted mutation; pipeline not yet visible on search-only retry',
          };
        }
        await ctx.recordResource(
          'GITLAB_PIPELINE',
          formatPipelineHandle(glConfig.project, found[0].id),
        );
        return { outcome: 'started', phase: 'pending' };
      }

      // Pre-mutation read-only probe so pre-connect/project errors leave attempted_mutation=false
      await this.gitlab.getProject(conn, glConfig.project, ctx.signal);

      const ref =
        ctx.config.compute.gitlabOptions?.ref ?? glConfig.branch ?? 'main';
      const dtName =
        ctx.config.compute.gitlabOptions?.dtName ?? ctx.config.metadata.dtId;
      const runnerTag =
        ctx.config.compute.gitlabOptions?.runnerTag ?? glConfig.runnerTag;

      const runtimeBundle = buildRuntimeConfigBundle(
        ctx.executionId,
        ctx.config,
        ctx.secrets,
        { includeStagedAssets: true },
      );

      const variables: GitLabVariableInput[] = [
        {
          key: 'DTAAS_EXECUTION_ID',
          value: ctx.executionId,
          variable_type: 'env_var',
        },
        { key: 'DTName', value: dtName, variable_type: 'env_var' },
        ...(runnerTag
          ? [
              {
                key: 'RunnerTag',
                value: runnerTag,
                variable_type: 'env_var' as const,
              },
            ]
          : []),
        {
          key: 'DTAAS_RUNTIME_CONFIG',
          value: JSON.stringify(runtimeBundle),
          variable_type: 'file',
        },
      ];

      await ctx.markAttemptedMutation();
      const created = await this.gitlab.triggerPipeline(
        conn,
        glConfig.project,
        ref,
        variables,
        ctx.signal,
      );
      await ctx.recordResource(
        'GITLAB_PIPELINE',
        formatPipelineHandle(glConfig.project, created.id),
      );

      return { outcome: 'started', phase: 'pending' };
    } catch (error: unknown) {
      if (isAbortError(error, ctx.signal)) throw error;
      const classified = classifyFailure(error, 'start_failed');
      if (classified.kind === 'unreachable') {
        return { outcome: 'unreachable', detail: classified.detail };
      }
      return {
        outcome: 'failed',
        reason: classified.reason,
        detail: classified.detail,
      };
    }
  }

  async observe(ctx: ProviderObserveContext): Promise<ObservationResult> {
    const glConfig = ctx.snapshot.config as GitLabProviderConfig;
    const conn = resolveGitLabConnection(glConfig, ctx.secrets);
    if (!conn) {
      return {
        isReachable: false,
        failureReason: 'compute_provider_credential_unavailable',
        platformDetail: 'GitLab compute provider token is unavailable',
        permanent: true,
      };
    }

    const pipelineRef = ctx.resources.find((r) => r.kind === 'GITLAB_PIPELINE');
    const parsed = pipelineRef
      ? parsePipelineHandle(pipelineRef.platformHandle)
      : undefined;

    try {
      if (!parsed) {
        await this.gitlab.getProject(conn, glConfig.project, ctx.signal);
        return {
          isReachable: true,
          observedStatus: 'pending',
          outputChunks: [],
          updatedLogCursor: ctx.logCursor,
          activeLifecycleScriptHandles: [],
        };
      }

      const parent = await this.gitlab.getPipeline(
        conn,
        parsed.project,
        parsed.pipelineId,
        ctx.signal,
      );
      const bridges = await this.gitlab.listBridges(
        conn,
        parsed.project,
        parsed.pipelineId,
        ctx.signal,
      );
      const downstream = bridges
        .map((b) => b.downstream_pipeline)
        .filter((p): p is GitLabPipelineResponse => Boolean(p));

      if (downstream.length === 0) {
        if (TERMINAL_PIPELINE_STATUSES.has(parent.status)) {
          return {
            isReachable: true,
            observedStatus: 'ended',
            endReason:
              parent.status === 'canceled'
                ? 'cancelled_externally'
                : 'start_failed',
            platformDetail: `Parent pipeline ended in "${parent.status}" without triggering a downstream DT pipeline`,
            outputChunks: [],
            updatedLogCursor: ctx.logCursor,
            activeLifecycleScriptHandles: [],
          };
        }
        return {
          isReachable: true,
          observedStatus: 'pending',
          outputChunks: [],
          updatedLogCursor: ctx.logCursor,
          activeLifecycleScriptHandles: [],
        };
      }

      if (downstream.length > 1) {
        return {
          isReachable: true,
          observedStatus: 'ended',
          endReason: 'start_failed',
          platformDetail: `Expected 1 downstream DT pipeline, found ${downstream.length}`,
          outputChunks: [],
          updatedLogCursor: ctx.logCursor,
          activeLifecycleScriptHandles: [],
        };
      }

      const child = downstream[0];
      const childProject = child.project_id
        ? String(child.project_id)
        : parsed.project;
      const jobs = (
        await this.gitlab.listJobs(conn, childProject, child.id, ctx.signal)
      ).sort((a, b) => a.id - b.id);

      const prevCursor = parseTraceCursor(ctx.logCursor);
      const nextOffsets: Record<string, number> = { ...prevCursor.jobs };
      const outputChunks: ObservationOutputChunk[] = [];

      for (const job of jobs) {
        const traceText = await this.gitlab.getJobTrace(
          conn,
          childProject,
          job.id,
          ctx.signal,
        );
        const traceBuf = Buffer.from(traceText, 'utf8');
        const key = String(job.id);
        const prevOffset = nextOffsets[key] ?? 0;
        const startOffset = traceBuf.byteLength >= prevOffset ? prevOffset : 0;
        if (traceBuf.byteLength > startOffset) {
          outputChunks.push({
            source: job.name,
            content: traceBuf.subarray(startOffset).toString('utf8'),
          });
        }
        nextOffsets[key] = traceBuf.byteLength;
      }

      const updatedLogCursor = JSON.stringify({ jobs: nextOffsets });
      const executeJob = findExecuteJob(jobs);
      const executeStartedAt = executeJob?.started_at
        ? new Date(executeJob.started_at)
        : undefined;

      if (!TERMINAL_PIPELINE_STATUSES.has(child.status)) {
        const isExecuteRunning =
          executeJob !== undefined &&
          !PRE_RUN_JOB_STATUSES.has(executeJob.status);
        return {
          isReachable: true,
          observedStatus: isExecuteRunning ? 'running' : 'pending',
          ...(executeStartedAt ? { executeStartedAt } : {}),
          outputChunks,
          updatedLogCursor,
          activeLifecycleScriptHandles: [],
        };
      }

      let endReason: ObservedEndReason;
      let exitCode: number | undefined;
      if (child.status === 'success') {
        endReason = 'exited';
        exitCode = 0;
      } else if (child.status === 'canceled') {
        endReason = 'cancelled_externally';
      } else if (
        jobs.some((j) => j.failure_reason === 'job_execution_timeout')
      ) {
        endReason = 'platform_time_limit';
      } else if (!executeStartedAt) {
        endReason = 'start_failed';
      } else {
        endReason = 'exited_nonzero';
        exitCode = 1;
      }

      return {
        isReachable: true,
        observedStatus: 'ended',
        ...(executeStartedAt ? { executeStartedAt } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
        endReason,
        platformDetail: `Downstream pipeline #${child.id} finished with status "${child.status}"`,
        outputChunks,
        updatedLogCursor,
        activeLifecycleScriptHandles: [],
      };
    } catch (error: unknown) {
      if (isAbortError(error, ctx.signal)) throw error;
      if (error instanceof GitLabHttpError && error.status === 404) {
        return {
          isReachable: true,
          observedStatus: 'gone',
          endReason: 'environment_gone',
          platformDetail: 'GitLab pipeline was not found (removed externally)',
          outputChunks: [],
          updatedLogCursor: ctx.logCursor,
          activeLifecycleScriptHandles: [],
        };
      }
      if (
        error instanceof GitLabHttpError &&
        (error.status === 401 || error.status === 403)
      ) {
        return {
          isReachable: false,
          failureReason: 'compute_provider_credential_unavailable',
          platformDetail: error.message,
          permanent: true,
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

  async stop(ctx: ProviderStopContext): Promise<StopResult> {
    const glConfig = ctx.snapshot.config as GitLabProviderConfig;
    const conn = resolveGitLabConnection(glConfig, ctx.secrets);
    if (!conn) {
      return {
        outcome: 'failed',
        reason: 'compute_provider_credential_unavailable',
        detail: 'GitLab compute provider token is unavailable',
      };
    }

    try {
      const pipelines = await this.discoverAndRecordPipelines(
        conn,
        glConfig.project,
        ctx,
      );
      if (pipelines.length === 0) {
        return { outcome: 'stopped' };
      }

      await this.cancelAndWaitAll(conn, pipelines, ctx.signal);
      return { outcome: 'stopped' };
    } catch (error: unknown) {
      if (isAbortError(error, ctx.signal)) throw error;
      const classified = classifyFailure(error, 'release_failed');
      if (classified.kind === 'unreachable') {
        return { outcome: 'unreachable', detail: classified.detail };
      }
      return {
        outcome: 'failed',
        reason: classified.reason,
        detail: classified.detail,
      };
    }
  }

  async release(ctx: ProviderReleaseContext): Promise<ReleaseResult> {
    const glConfig = ctx.snapshot.config as GitLabProviderConfig;
    const conn = resolveGitLabConnection(glConfig, ctx.secrets);
    if (!conn) {
      return {
        outcome: 'failed',
        reason: 'compute_provider_credential_unavailable',
        detail: 'GitLab compute provider token is unavailable',
      };
    }

    const handles = new Map<string, ParsedPipelineHandle>();
    for (const ref of ctx.resources) {
      if (ref.kind !== 'GITLAB_PIPELINE') continue;
      const parsed = parsePipelineHandle(ref.platformHandle);
      if (parsed) handles.set(ref.platformHandle, parsed);
    }

    try {
      if (ctx.firstAttemptAt) {
        const since = new Date(ctx.firstAttemptAt.getTime() - this.clockSkewMs);
        const found = await this.gitlab.findPipelinesByExecutionId(
          conn,
          glConfig.project,
          ctx.executionId,
          since,
          ctx.signal,
        );
        for (const p of found) {
          const key = formatPipelineHandle(glConfig.project, p.id);
          if (!handles.has(key)) {
            handles.set(key, { project: glConfig.project, pipelineId: p.id });
          }
        }
      }

      const targets = [...handles.values()];
      if (targets.length === 0) {
        return { outcome: 'released', releasedHandles: [] };
      }

      await this.cancelAndWaitAll(conn, targets, ctx.signal);
      return {
        outcome: 'released',
        releasedHandles: targets.map((t) =>
          formatPipelineHandle(t.project, t.pipelineId),
        ),
      };
    } catch (error: unknown) {
      if (isAbortError(error, ctx.signal)) throw error;
      const classified = classifyFailure(error, 'release_failed');
      if (classified.kind === 'unreachable') {
        return { outcome: 'unreachable', detail: classified.detail };
      }
      return {
        outcome: 'failed',
        reason: classified.reason,
        detail: classified.detail,
      };
    }
  }

  private async discoverAndRecordPipelines(
    conn: GitLabConnection,
    project: string,
    ctx: ProviderStopContext,
  ): Promise<ParsedPipelineHandle[]> {
    const handles = new Map<string, ParsedPipelineHandle>();
    for (const ref of ctx.resources) {
      if (ref.kind !== 'GITLAB_PIPELINE') continue;
      const parsed = parsePipelineHandle(ref.platformHandle);
      if (parsed) handles.set(ref.platformHandle, parsed);
    }

    if (!ctx.priorProvisionSucceeded || handles.size === 0) {
      const since = new Date(ctx.firstAttemptAt.getTime() - this.clockSkewMs);
      const found = await this.gitlab.findPipelinesByExecutionId(
        conn,
        project,
        ctx.executionId,
        since,
        ctx.signal,
      );
      for (const p of found) {
        const key = formatPipelineHandle(project, p.id);
        if (!handles.has(key)) {
          await ctx.recordResource('GITLAB_PIPELINE', key);
          handles.set(key, { project, pipelineId: p.id });
        }
      }
    }
    return [...handles.values()];
  }

  private async cancelAndWaitAll(
    conn: GitLabConnection,
    roots: readonly ParsedPipelineHandle[],
    signal?: AbortSignal,
  ): Promise<void> {
    const allTargets = new Map<string, ParsedPipelineHandle>();
    for (const root of roots) {
      allTargets.set(formatPipelineHandle(root.project, root.pipelineId), root);
      let bridges: Awaited<ReturnType<IGitLabClient['listBridges']>>;
      try {
        bridges = await this.gitlab.listBridges(
          conn,
          root.project,
          root.pipelineId,
          signal,
        );
      } catch (error: unknown) {
        if (error instanceof GitLabHttpError && error.status === 404) {
          allTargets.delete(
            formatPipelineHandle(root.project, root.pipelineId),
          );
          continue;
        }
        throw error;
      }
      for (const b of bridges) {
        const ds = b.downstream_pipeline;
        if (!ds) continue;
        const dsProject = ds.project_id ? String(ds.project_id) : root.project;
        allTargets.set(formatPipelineHandle(dsProject, ds.id), {
          project: dsProject,
          pipelineId: ds.id,
        });
      }
    }

    for (const [key, target] of allTargets.entries()) {
      let current: GitLabPipelineResponse;
      try {
        current = await this.gitlab.getPipeline(
          conn,
          target.project,
          target.pipelineId,
          signal,
        );
      } catch (error: unknown) {
        if (error instanceof GitLabHttpError && error.status === 404) {
          allTargets.delete(key);
          continue;
        }
        throw error;
      }
      if (!TERMINAL_PIPELINE_STATUSES.has(current.status)) {
        try {
          await this.gitlab.cancelPipeline(
            conn,
            target.project,
            target.pipelineId,
            signal,
          );
        } catch (error: unknown) {
          if (error instanceof GitLabHttpError && error.status === 404) {
            allTargets.delete(key);
            continue;
          }
          throw error;
        }
      }
    }

    for (;;) {
      let allTerminal = true;
      for (const [key, target] of allTargets.entries()) {
        let current: GitLabPipelineResponse;
        try {
          current = await this.gitlab.getPipeline(
            conn,
            target.project,
            target.pipelineId,
            signal,
          );
        } catch (error: unknown) {
          if (error instanceof GitLabHttpError && error.status === 404) {
            allTargets.delete(key);
            continue;
          }
          throw error;
        }
        if (!TERMINAL_PIPELINE_STATUSES.has(current.status)) {
          allTerminal = false;
          break;
        }
      }
      if (allTerminal) return;
      await delay(CANCEL_POLL_INTERVAL_MS, signal);
    }
  }
}

function findExecuteJob(
  jobs: readonly GitLabJobResponse[],
): GitLabJobResponse | undefined {
  const executeJobs = jobs.filter((j) => j.stage === 'execute');
  return executeJobs.at(-1) ?? jobs.at(-1);
}

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import type { IConfig } from '../../../src/config/config.interface.js';
import type { NormalizedDtConfig } from '../../../src/dt-configuration/index.js';
import {
  GitLabClient,
  GitLabComputeProviderAdapter,
  type IGitLabClient,
  type ReleaseResult,
} from '../../../src/provider-adapters/index.js';
import type { ComputeProviderSnapshot } from '../../../src/provider-registry/index.js';

interface FakePipelineState {
  id: number;
  project_id: number;
  ref: string;
  status: string;
  variables: Array<{ key: string; value: string; variable_type?: string }>;
  jobs: Array<{
    id: number;
    name: string;
    stage: string;
    status: string;
    started_at: string | null;
    failure_reason: string | null;
    trace: string;
  }>;
}

describe('GitLabComputeProviderAdapter + GitLabClient (direct single-pipeline fake HTTP API v4)', () => {
  let server: http.Server;
  let baseUrl: string;
  let nextId = 100;
  let pipelines = new Map<number, FakePipelineState>();
  let triggerCalls = 0;
  let cancelCalls: number[] = [];
  let force404Project = false;
  let force500Once = false;

  beforeAll(async () => {
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (force500Once) {
        force500Once = false;
        res.statusCode = 500;
        res.end(JSON.stringify({ message: '500 Internal Server Error' }));
        return;
      }
      if (req.headers['private-token'] !== 'glpat-valid') {
        res.statusCode = 401;
        res.end(JSON.stringify({ message: '401 Unauthorized' }));
        return;
      }

      const bodyChunks: Buffer[] = [];
      for await (const chunk of req) bodyChunks.push(chunk as Buffer);
      const bodyStr = Buffer.concat(bodyChunks).toString('utf8');

      const projectMatch = /^\/api\/v4\/projects\/([^/]+)$/.exec(url.pathname);
      if (projectMatch && req.method === 'GET') {
        if (
          force404Project ||
          decodeURIComponent(projectMatch[1]) === 'missing/proj'
        ) {
          res.statusCode = 404;
          res.end(JSON.stringify({ message: '404 Project Not Found' }));
          return;
        }
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            id: 77,
            default_branch: 'master',
            path_with_namespace: decodeURIComponent(projectMatch[1]),
          }),
        );
        return;
      }

      if (
        /^\/api\/v4\/projects\/[^/]+\/pipeline$/.test(url.pathname) &&
        req.method === 'POST'
      ) {
        triggerCalls += 1;
        const parsed = JSON.parse(bodyStr) as {
          ref: string;
          variables: Array<{
            key: string;
            value: string;
            variable_type?: string;
          }>;
        };
        const id = nextId++;
        const state: FakePipelineState = {
          id,
          project_id: 77,
          ref: parsed.ref,
          status: 'pending',
          variables: parsed.variables,
          jobs: [],
        };
        pipelines.set(id, state);
        res.statusCode = 201;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            id,
            project_id: 77,
            status: 'pending',
            ref: parsed.ref,
          }),
        );
        return;
      }

      if (
        /^\/api\/v4\/projects\/[^/]+\/pipelines$/.test(url.pathname) &&
        req.method === 'GET'
      ) {
        const all = [...pipelines.values()].map((p) => ({
          id: p.id,
          project_id: p.project_id,
          status: p.status,
        }));
        const page = Math.max(1, Number(url.searchParams.get('page') ?? '1'));
        const perPage = Math.max(
          1,
          Number(url.searchParams.get('per_page') ?? '20'),
        );
        const start = (page - 1) * perPage;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(all.slice(start, start + perPage)));
        return;
      }

      const varsMatch =
        /^\/api\/v4\/projects\/[^/]+\/pipelines\/(\d+)\/variables$/.exec(
          url.pathname,
        );
      if (varsMatch && req.method === 'GET') {
        const p = pipelines.get(Number(varsMatch[1]));
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(p?.variables ?? []));
        return;
      }

      const pipMatch = /^\/api\/v4\/projects\/[^/]+\/pipelines\/(\d+)$/.exec(
        url.pathname,
      );
      if (pipMatch && req.method === 'GET') {
        const p = pipelines.get(Number(pipMatch[1]));
        if (!p) {
          res.statusCode = 404;
          res.end('{}');
          return;
        }
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            id: p.id,
            project_id: p.project_id,
            status: p.status,
          }),
        );
        return;
      }

      const jobsMatch =
        /^\/api\/v4\/projects\/[^/]+\/pipelines\/(\d+)\/jobs$/.exec(
          url.pathname,
        );
      if (jobsMatch && req.method === 'GET') {
        const p = pipelines.get(Number(jobsMatch[1]));
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(p?.jobs ?? []));
        return;
      }

      const traceMatch =
        /^\/api\/v4\/projects\/[^/]+\/jobs\/(\d+)\/trace$/.exec(url.pathname);
      if (traceMatch && req.method === 'GET') {
        const jobId = Number(traceMatch[1]);
        for (const p of pipelines.values()) {
          const j = p.jobs.find((x) => x.id === jobId);
          if (j) {
            res.end(j.trace);
            return;
          }
        }
        res.statusCode = 404;
        res.end('');
        return;
      }

      const cancelMatch =
        /^\/api\/v4\/projects\/[^/]+\/pipelines\/(\d+)\/cancel$/.exec(
          url.pathname,
        );
      if (cancelMatch && req.method === 'POST') {
        const id = Number(cancelMatch[1]);
        cancelCalls.push(id);
        const p = pipelines.get(id);
        if (p) p.status = 'canceled';
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ id, status: 'canceled' }));
        return;
      }

      res.statusCode = 404;
      res.end('unhandled');
    });

    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  beforeEach(() => {
    pipelines = new Map();
    triggerCalls = 0;
    cancelCalls = [];
    force404Project = false;
    force500Once = false;
  });

  function makeAdapter(gitlab?: IGitLabClient): GitLabComputeProviderAdapter {
    const cfg = {
      getExecutions: () => ({
        observeTimeoutSec: 5,
        gitlabClockSkewSec: 60,
      }),
    } as unknown as IConfig;
    return new GitLabComputeProviderAdapter(
      gitlab ?? new GitLabClient(cfg),
      cfg,
    );
  }

  function makeSnapshot(
    overrides: Partial<{
      project: string;
      branch?: string;
      runnerTag?: string;
    }> = {},
  ): ComputeProviderSnapshot {
    return {
      computeProviderId: 'cp-gl',
      name: 'gl-prod',
      providerKind: 'gitlab',
      maxJobDurationSec: 3600,
      config: {
        url: baseUrl,
        project: overrides.project ?? 'dtaas/runner',
        ...(overrides.branch !== undefined ? { branch: overrides.branch } : {}),
        ...(overrides.runnerTag !== undefined
          ? { runnerTag: overrides.runnerTag }
          : {}),
      },
      capabilities: {},
    };
  }

  function makeConfig(withRuntimeData = true): NormalizedDtConfig {
    return {
      manifest: {
        id: 'mass-spring',
        version: '1.0.0',
        mode: 'one_off',
        workingDir: '/dt',
        lifecycle: { execute: ['./lifecycle/execute'] },
        ...(withRuntimeData ? { parameters: { p: 1 } } : {}),
      },
      assets: [
        {
          name: 'code',
          mode: 'stage',
          targetPath: '/dt',
          source: {
            type: 'git',
            uri: 'https://gitlab.example.org/dt.git',
            branch: 'main',
            credentialRef: { scope: 'user', name: 'stage-pat' },
          },
        },
      ],
      infrastructure: {
        image: 'eclipse-temurin:17-jre',
        timeouts: {
          stagingSec: 60,
          maxRuntimeSec: 600,
          saveSec: 30,
          terminateSec: 30,
        },
      },
      externalServices: [],
      physicalTwins: [],
      rawDocuments: [],
    };
  }

  it('auto-resolves default_branch, sends DTAAS_IMAGE + DTAAS_JOB_SPEC + pure DTAAS_RUNTIME_CONFIG, retries search-only, and tracks direct jobs & traces', async () => {
    const adapter = makeAdapter();
    let mutated = false;
    const resources: Array<{
      kind: 'DOCKER_CONTAINER' | 'DOCKER_NETWORK' | 'GITLAB_PIPELINE';
      platformHandle: string;
    }> = [];

    // 404 project leaves attempted_mutation=false
    force404Project = true;
    const missingProj = await adapter.start({
      executionId: 'exec-gl-1',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources,
      priorAttemptedMutation: false,
      firstAttemptAt: new Date(),
      markAttemptedMutation: async () => {
        mutated = true;
      },
      recordResource: async () => {},
    });
    expect(missingProj).toMatchObject({
      outcome: 'failed',
      reason: 'start_failed',
    });
    expect(mutated).toBe(false);
    expect(triggerCalls).toBe(0);

    // 401 unauthorized maps to compute_provider_credential_unavailable
    force404Project = false;
    const badAuth = await adapter.start({
      executionId: 'exec-gl-1',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'wrong' } },
      resources,
      priorAttemptedMutation: false,
      firstAttemptAt: new Date(),
      markAttemptedMutation: async () => {
        mutated = true;
      },
      recordResource: async () => {},
    });
    expect(badAuth).toMatchObject({
      outcome: 'failed',
      reason: 'compute_provider_credential_unavailable',
    });
    expect(mutated).toBe(false);

    // Valid start (omits branch on provider -> auto-resolves project.default_branch = 'master')
    const config = makeConfig();
    const script =
      '#!/bin/sh\ni=0\nwhile [ "$i" -lt 2 ]; do i=$((i + 1)); done\n';
    const label = '${LITERAL}';
    const started = await adapter.start({
      executionId: 'exec-gl-1',
      config: {
        ...config,
        manifest: { ...config.manifest, parameters: { label } },
        assets: [
          ...config.assets,
          {
            name: 'script',
            mode: 'stage',
            targetPath: '/dt',
            source: { type: 'inline', files: { 'lifecycle/execute': script } },
          },
        ],
      },
      snapshot: makeSnapshot({ runnerTag: 'linux' }),
      secrets: {
        compute_provider: { kind: 'token', token: 'glpat-valid' },
        'staged:code': { kind: 'token', token: 'glpat-stage-only' },
      },
      resources,
      priorAttemptedMutation: false,
      firstAttemptAt: new Date(),
      markAttemptedMutation: async () => {
        mutated = true;
      },
      recordResource: async (kind, platformHandle) => {
        resources.push({ kind, platformHandle });
      },
    });
    expect(started).toEqual({ outcome: 'started', phase: 'pending' });
    expect(mutated).toBe(true);
    expect(triggerCalls).toBe(1);
    expect(resources).toHaveLength(1);

    const pipelineId = Number(resources[0].platformHandle.split(':')[1]);
    const pipeline = pipelines.get(pipelineId) as FakePipelineState;
    expect(pipeline.ref).toBe('master');
    expect(pipeline.variables.find((v) => v.key === 'DTAAS_IMAGE')?.value).toBe(
      'eclipse-temurin:17-jre',
    );
    expect(
      pipeline.variables.find((v) => v.key === 'DTAAS_RUNNER_TAG')?.value,
    ).toBe('linux');

    const jobSpecVar = pipeline.variables.find(
      (v) => v.key === 'DTAAS_JOB_SPEC',
    );
    expect(jobSpecVar?.variable_type).toBe('file');
    expect(jobSpecVar?.value).toContain('glpat-stage-only');
    expect(jobSpecVar?.value).not.toContain('glpat-valid');
    expect(jobSpecVar?.value).not.toContain('$');
    expect(
      JSON.parse(jobSpecVar?.value ?? '{}').staged[1].source.files[
        'lifecycle/execute'
      ],
    ).toBe(script);

    const runtimeVar = pipeline.variables.find(
      (v) => v.key === 'DTAAS_RUNTIME_CONFIG',
    );
    expect(runtimeVar?.variable_type).toBe('file');
    expect(runtimeVar?.value).not.toContain('glpat-valid');
    expect(runtimeVar?.value).not.toContain('glpat-stage-only');
    expect(runtimeVar?.value).not.toContain('$');
    expect(JSON.parse(runtimeVar?.value ?? '{}').parameters).toEqual({ label });

    // Crash retry runs search-only (MUST NOT re-POST)
    const recoveredResources: typeof resources = [];
    const retryRes = await adapter.start({
      executionId: 'exec-gl-1',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources: recoveredResources,
      priorAttemptedMutation: true,
      firstAttemptAt: new Date(),
      markAttemptedMutation: async () => {},
      recordResource: async (kind, platformHandle) => {
        recoveredResources.push({ kind, platformHandle });
      },
    });
    expect(retryRes).toEqual({ outcome: 'started', phase: 'pending' });
    expect(triggerCalls).toBe(1);
    expect(recoveredResources).toEqual(resources);

    // Direct pipeline job in pending -> observedStatus: 'pending'
    pipeline.status = 'running';
    pipeline.jobs = [
      {
        id: 902,
        name: 'execute_tagged',
        stage: 'execute',
        status: 'pending',
        started_at: null,
        failure_reason: null,
        trace: '',
      },
    ];

    const obsPending = await adapter.observe({
      executionId: 'exec-gl-1',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources,
      logCursor: null,
      unconfirmedScriptHandles: [],
    });
    expect(obsPending).toMatchObject({
      isReachable: true,
      observedStatus: 'pending',
    });
    expect(
      obsPending.isReachable && obsPending.executeStartedAt,
    ).toBeUndefined();

    // Job enters running + produces trace
    pipeline.jobs[0].status = 'running';
    pipeline.jobs[0].started_at = '2026-12-03T15:00:10.000Z';
    pipeline.jobs[0].trace = 'tick 1\n';

    const cursor1 = obsPending.isReachable ? obsPending.updatedLogCursor : null;
    const obsRun = await adapter.observe({
      executionId: 'exec-gl-1',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources,
      logCursor: cursor1,
      unconfirmedScriptHandles: [],
    });
    expect(obsRun).toMatchObject({
      isReachable: true,
      observedStatus: 'running',
      executeStartedAt: new Date('2026-12-03T15:00:10.000Z'),
      outputChunks: [{ source: 'execute_tagged', content: 'tick 1\n' }],
    });

    // Stop discovers & cancels direct pipeline, release confirms terminal
    const stopped = await adapter.stop({
      executionId: 'exec-gl-1',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources: [],
      priorProvisionSucceeded: false,
      firstAttemptAt: new Date(),
      stopTimeoutSec: 5,
      recordResource: async (kind, platformHandle) => {
        expect(kind).toBe('GITLAB_PIPELINE');
        expect(platformHandle).toBe(`dtaas/runner:${pipelineId}`);
      },
    });
    expect(stopped).toEqual({ outcome: 'stopped' });
    expect(cancelCalls).toEqual([pipelineId]);

    const released = await adapter.release({
      executionId: 'exec-gl-1',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources,
    });
    expect(released).toEqual({
      outcome: 'released',
      releasedHandles: [`dtaas/runner:${pipelineId}`],
    });
  });

  it('omits DTAAS_RUNTIME_CONFIG when no runtime data exists, handles 500/404, retries, timeout failure_reason, and pagination', async () => {
    const adapter = makeAdapter();

    // Omit DTAAS_RUNTIME_CONFIG and DTAAS_RUNNER_TAG when absent
    const resBare: Array<{
      kind: 'DOCKER_CONTAINER' | 'DOCKER_NETWORK' | 'GITLAB_PIPELINE';
      platformHandle: string;
    }> = [];
    await adapter.start({
      executionId: 'exec-gl-bare',
      config: makeConfig(false),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources: resBare,
      priorAttemptedMutation: false,
      firstAttemptAt: new Date(),
      markAttemptedMutation: async () => {},
      recordResource: async (k, h) => {
        resBare.push({ kind: k, platformHandle: h });
      },
    });
    const barePid = Number(resBare[0].platformHandle.split(':')[1]);
    const barePipeline = pipelines.get(barePid)!;
    expect(
      barePipeline.variables.find((v) => v.key === 'DTAAS_RUNTIME_CONFIG'),
    ).toBeUndefined();
    expect(
      barePipeline.variables.find((v) => v.key === 'DTAAS_RUNNER_TAG'),
    ).toBeUndefined();
    expect(
      barePipeline.variables.find((v) => v.key === 'DTAAS_JOB_SPEC'),
    ).toBeDefined();

    // 1. HTTP 500 -> transient unreachable
    force500Once = true;
    const err500 = await adapter.start({
      executionId: 'exec-gl-500',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources: [],
      priorAttemptedMutation: false,
      firstAttemptAt: new Date(),
      markAttemptedMutation: async () => {},
      recordResource: async () => {},
    });
    expect(err500).toMatchObject({ outcome: 'unreachable' });

    // 2. observe() on 404 pipeline -> observedStatus: 'gone'
    const obs404 = await adapter.observe({
      executionId: 'exec-gl-gone',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources: [
        { kind: 'GITLAB_PIPELINE', platformHandle: 'dtaas/runner:999999' },
      ],
      logCursor: null,
      unconfirmedScriptHandles: [],
    });
    expect(obs404).toMatchObject({
      isReachable: true,
      observedStatus: 'gone',
      endReason: 'environment_gone',
    });

    // 3. observe() selects latest execute job attempt & maps job_execution_timeout -> platform_time_limit
    const retryPid = 600;
    pipelines.set(retryPid, {
      id: retryPid,
      project_id: 77,
      ref: 'main',
      status: 'failed',
      variables: [{ key: 'DTAAS_EXECUTION_ID', value: 'exec-gl-retry' }],
      jobs: [
        {
          id: 910,
          name: 'execute_untagged',
          stage: 'execute',
          status: 'failed',
          started_at: '2026-12-03T15:00:00.000Z',
          failure_reason: 'runner_configuration_error',
          trace: 'attempt 1 failed\n',
        },
        {
          id: 915,
          name: 'execute_untagged',
          stage: 'execute',
          status: 'failed',
          started_at: '2026-12-03T15:01:00.000Z',
          failure_reason: 'job_execution_timeout',
          trace: 'attempt 2 timed out\n',
        },
      ],
    });
    const obsTimeout = await adapter.observe({
      executionId: 'exec-gl-retry',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources: [
        {
          kind: 'GITLAB_PIPELINE',
          platformHandle: `dtaas/runner:${retryPid}`,
        },
      ],
      logCursor: null,
      unconfirmedScriptHandles: [],
    });
    expect(obsTimeout).toMatchObject({
      isReachable: true,
      observedStatus: 'ended',
      endReason: 'platform_time_limit',
      executeStartedAt: new Date('2026-12-03T15:01:00.000Z'),
    });

    // 3b. observe() maps runner/image startup failure_reason to start_failed without backfilling executeStartedAt
    const pullFailPid = 601;
    pipelines.set(pullFailPid, {
      id: pullFailPid,
      project_id: 77,
      ref: 'main',
      status: 'failed',
      variables: [{ key: 'DTAAS_EXECUTION_ID', value: 'exec-gl-pull-fail' }],
      jobs: [
        {
          id: 920,
          name: 'execute_untagged',
          stage: 'execute',
          status: 'failed',
          started_at: '2026-12-03T15:02:00.000Z',
          failure_reason: 'runner_configuration_error',
          trace: 'ERROR: Job failed: failed to pull image\n',
        },
      ],
    });
    const obsPullFail = await adapter.observe({
      executionId: 'exec-gl-pull-fail',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources: [
        {
          kind: 'GITLAB_PIPELINE',
          platformHandle: `dtaas/runner:${pullFailPid}`,
        },
      ],
      logCursor: null,
      unconfirmedScriptHandles: [],
    });
    expect(obsPullFail).toMatchObject({
      isReachable: true,
      observedStatus: 'ended',
      endReason: 'start_failed',
    });
    expect(
      obsPullFail.isReachable && obsPullFail.executeStartedAt,
    ).toBeUndefined();
    expect(obsPullFail.isReachable && obsPullFail.exitCode).toBeUndefined();

    // 3c. observe() maps script_failure to exited_nonzero without fabricating an exitCode
    const scriptFailPid = 602;
    pipelines.set(scriptFailPid, {
      id: scriptFailPid,
      project_id: 77,
      ref: 'main',
      status: 'failed',
      variables: [{ key: 'DTAAS_EXECUTION_ID', value: 'exec-gl-script-fail' }],
      jobs: [
        {
          id: 921,
          name: 'execute_untagged',
          stage: 'execute',
          status: 'failed',
          started_at: '2026-12-03T15:03:00.000Z',
          failure_reason: 'script_failure',
          trace: 'AT_FAILING_BEFORE_EXIT\n',
        },
      ],
    });
    const obsScriptFail = await adapter.observe({
      executionId: 'exec-gl-script-fail',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources: [
        {
          kind: 'GITLAB_PIPELINE',
          platformHandle: `dtaas/runner:${scriptFailPid}`,
        },
      ],
      logCursor: null,
      unconfirmedScriptHandles: [],
    });
    expect(obsScriptFail).toMatchObject({
      isReachable: true,
      observedStatus: 'ended',
      endReason: 'exited_nonzero',
      executeStartedAt: new Date('2026-12-03T15:03:00.000Z'),
    });
    expect(obsScriptFail.isReachable && obsScriptFail.exitCode).toBeUndefined();

    // 4. Pagination past page 1 (>20 pipelines) + release() discovering and cancelling
    for (let i = 0; i < 22; i += 1) {
      const pid = 700 + i;
      pipelines.set(pid, {
        id: pid,
        project_id: 77,
        ref: 'main',
        status: 'success',
        variables: [{ key: 'DTAAS_EXECUTION_ID', value: `other-${i}` }],
        jobs: [],
      });
    }
    const targetPid = 799;
    pipelines.set(targetPid, {
      id: targetPid,
      project_id: 77,
      ref: 'main',
      status: 'running',
      variables: [{ key: 'DTAAS_EXECUTION_ID', value: 'exec-gl-paged' }],
      jobs: [],
    });

    const rel = await adapter.release({
      executionId: 'exec-gl-paged',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources: [],
      firstAttemptAt: new Date(),
    });
    expect(rel).toEqual({
      outcome: 'released',
      releasedHandles: [`dtaas/runner:${targetPid}`],
    });
    expect(cancelCalls).toContain(targetPid);
    expect(pipelines.get(targetPid)?.status).toBe('canceled');

    // 5. release() treats 404 pipeline handle as already released
    const rel404 = await adapter.release({
      executionId: 'exec-gl-404-rel',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources: [
        { kind: 'GITLAB_PIPELINE', platformHandle: 'dtaas/runner:888888' },
      ],
    });
    expect(rel404).toEqual({
      outcome: 'released',
      releasedHandles: ['dtaas/runner:888888'],
    });
  });

  it('stops waiting for a canceling pipeline after a bounded time without re-posting cancel', async () => {
    jest.useFakeTimers();
    const controller = new AbortController();
    const cancelSpy = jest.fn(async () => ({ id: 42, status: 'canceling' }));
    const adapter = makeAdapter({
      getPipeline: async () => ({ id: 42, status: 'canceling' }),
      cancelPipeline: cancelSpy,
    } as unknown as IGitLabClient);
    let result: ReleaseResult | undefined;
    const pending = adapter
      .release({
        executionId: 'exec-1',
        config: makeConfig(),
        snapshot: makeSnapshot(),
        secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
        resources: [
          { kind: 'GITLAB_PIPELINE', platformHandle: 'dtaas/runner:42' },
        ],
        signal: controller.signal,
      })
      .then(
        (value) => {
          result = value;
        },
        () => undefined,
      );
    try {
      await jest.advanceTimersByTimeAsync(26_000);
      expect(cancelSpy).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        outcome: 'unreachable',
        detail: expect.stringContaining('not terminal'),
      });
    } finally {
      controller.abort();
      await pending;
      jest.useRealTimers();
    }
  });

  it('reports a request timeout during a body read as unreachable when the caller did not abort', async () => {
    const adapter = makeAdapter();
    const timeout = Object.assign(new Error('The operation timed out'), {
      name: 'TimeoutError',
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          new ReadableStream({
            start: (controller) => controller.error(timeout),
          }),
        ),
    );
    try {
      const result = await adapter.start({
        executionId: 'exec-gl-body-timeout',
        config: makeConfig(),
        snapshot: makeSnapshot(),
        secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
        resources: [],
        priorAttemptedMutation: false,
        firstAttemptAt: new Date(),
        signal: new AbortController().signal,
        markAttemptedMutation: async () => {},
        recordResource: async () => {},
      });
      expect(result).toMatchObject({ outcome: 'unreachable' });
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import type { IConfig } from '../../../src/config/config.interface.js';
import type { NormalizedDtConfig } from '../../../src/dt-configuration/index.js';
import {
  GitLabClient,
  GitLabComputeProviderAdapter,
} from '../../../src/provider-adapters/index.js';
import type { ComputeProviderSnapshot } from '../../../src/provider-registry/index.js';

interface FakePipelineState {
  id: number;
  project_id: number;
  status: string;
  variables: Array<{ key: string; value: string; variable_type?: string }>;
  bridges: Array<{
    id: number;
    name: string;
    status: string;
    downstream_pipeline: {
      id: number;
      project_id: number;
      status: string;
    } | null;
  }>;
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

describe('GitLabComputeProviderAdapter + GitLabClient (fake HTTP GitLab API v4)', () => {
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

      // Project lookup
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
            path_with_namespace: decodeURIComponent(projectMatch[1]),
          }),
        );
        return;
      }

      // POST trigger pipeline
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
          status: 'pending',
          variables: parsed.variables,
          bridges: [],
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

      // GET pipelines list (supports pagination)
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

      // GET pipeline variables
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

      // GET single pipeline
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

      // GET bridges
      const brMatch =
        /^\/api\/v4\/projects\/[^/]+\/pipelines\/(\d+)\/bridges$/.exec(
          url.pathname,
        );
      if (brMatch && req.method === 'GET') {
        const p = pipelines.get(Number(brMatch[1]));
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(p?.bridges ?? []));
        return;
      }

      // GET jobs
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

      // GET job trace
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

      // POST cancel pipeline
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

  function makeAdapter(): GitLabComputeProviderAdapter {
    const cfg = {
      getExecutions: () => ({
        observeTimeoutSec: 5,
        gitlabClockSkewSec: 60,
      }),
    } as unknown as IConfig;
    return new GitLabComputeProviderAdapter(new GitLabClient(cfg), cfg);
  }

  function makeSnapshot(project = 'dtaas/runner'): ComputeProviderSnapshot {
    return {
      computeProviderId: 'cp-gl',
      name: 'gl-prod',
      providerKind: 'gitlab',
      config: { url: baseUrl, project, branch: 'main', runnerTag: 'linux' },
      capabilities: {},
    };
  }

  function makeConfig(): NormalizedDtConfig {
    return {
      schemaVersion: '0.1-alpha',
      metadata: { dtId: 'dt-gl', version: '1.0.0' },
      stagedArtifacts: [
        {
          name: 'code',
          assetType: 'dt',
          mountPath: '/dt',
          source: { kind: 'git', uri: 'https://gitlab.example.org/dt.git' },
          credentialRef: { scope: 'user', name: 'stage-pat' },
        },
      ],
      runtimeConnections: [],
      runtimeParameters: { p: 1 },
      compute: {
        platform: 'GITLAB_CI',
        mode: 'ONE_OFF',
        timeouts: {
          stagingTimeoutSec: 60,
          maxRuntimeSec: 600,
          saveTimeoutSec: 30,
          terminateTimeoutSec: 30,
        },
        gitlabOptions: { dtName: 'mass-spring', ref: 'main' },
      },
      rawDocument: {},
    };
  }

  it('triggers once with file variable (zero compute_provider token leak), runs search-only on crash retry, and tracks execute-stage readiness + per-job trace cursor', async () => {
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

    // Valid start
    const started = await adapter.start({
      executionId: 'exec-gl-1',
      config: makeConfig(),
      snapshot: makeSnapshot(),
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

    const parentId = Number(resources[0].platformHandle.split(':')[1]);
    const parent = pipelines.get(parentId) as FakePipelineState;
    const runtimeVar = parent.variables.find(
      (v) => v.key === 'DTAAS_RUNTIME_CONFIG',
    );
    expect(runtimeVar?.variable_type).toBe('file');
    expect(runtimeVar?.value).not.toContain('glpat-valid');
    expect(runtimeVar?.value).toContain('glpat-stage-only');

    // Simulate crash before recordResource was persisted, then priorAttemptedMutation=true retry:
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
    expect(triggerCalls).toBe(1); // MUST NOT re-POST!
    expect(recoveredResources).toEqual(resources);

    // Add child downstream pipeline in `create` stage (execute still pending -> overall pending per FR7)
    const childId = 500;
    const child: FakePipelineState = {
      id: childId,
      project_id: 77,
      status: 'running',
      variables: [],
      bridges: [],
      jobs: [
        {
          id: 901,
          name: 'create-env',
          stage: 'create',
          status: 'running',
          started_at: '2026-12-03T15:00:00.000Z',
          failure_reason: null,
          trace: 'creating...\n',
        },
        {
          id: 902,
          name: 'execute-dt',
          stage: 'execute',
          status: 'pending',
          started_at: null,
          failure_reason: null,
          trace: '',
        },
      ],
    };
    pipelines.set(childId, child);
    parent.status = 'running';
    parent.bridges = [
      {
        id: 1,
        name: 'trigger-dt',
        status: 'success',
        downstream_pipeline: { id: childId, project_id: 77, status: 'running' },
      },
    ];

    const obsCreate = await adapter.observe({
      executionId: 'exec-gl-1',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources,
      logCursor: null,
      unconfirmedScriptHandles: [],
    });
    expect(obsCreate).toMatchObject({
      isReachable: true,
      observedStatus: 'pending',
      outputChunks: [{ source: 'create-env', content: 'creating...\n' }],
    });
    expect(obsCreate.isReachable && obsCreate.executeStartedAt).toBeUndefined();

    // Now execute starts + appends trace, then finishes
    child.jobs[0].status = 'success';
    child.jobs[1].status = 'running';
    child.jobs[1].started_at = '2026-12-03T15:00:10.000Z';
    child.jobs[1].trace = 'tick 1\n';

    const cursor1 = obsCreate.isReachable ? obsCreate.updatedLogCursor : null;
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
      outputChunks: [{ source: 'execute-dt', content: 'tick 1\n' }],
    });

    // Stop discovers/cancels both parent + downstream & release confirms terminal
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
        expect(platformHandle).toBe(`dtaas/runner:${parentId}`);
      },
    });
    expect(stopped).toEqual({ outcome: 'stopped' });
    expect(cancelCalls).toEqual([parentId, childId]);

    const released = await adapter.release({
      executionId: 'exec-gl-1',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources,
    });
    expect(released).toEqual({
      outcome: 'released',
      releasedHandles: [`dtaas/runner:${parentId}`],
    });
  });

  it('handles HTTP 500 as transient, 404 as gone/released, latest retry job attempt, pagination beyond page 1, and release search-and-cancel', async () => {
    const adapter = makeAdapter();

    // 1. HTTP 500 -> transient unreachable (not permanent start_failed)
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

    // 3. observe() selects latest (highest-ID) execute job attempt when retries exist
    const retryParentId = 600;
    const retryChildId = 601;
    pipelines.set(retryParentId, {
      id: retryParentId,
      project_id: 77,
      status: 'running',
      variables: [{ key: 'DTAAS_EXECUTION_ID', value: 'exec-gl-retry' }],
      bridges: [
        {
          id: 2,
          name: 'trigger-dt',
          status: 'running',
          downstream_pipeline: {
            id: retryChildId,
            project_id: 77,
            status: 'running',
          },
        },
      ],
      jobs: [],
    });
    pipelines.set(retryChildId, {
      id: retryChildId,
      project_id: 77,
      status: 'running',
      variables: [],
      bridges: [],
      jobs: [
        {
          id: 910,
          name: 'execute-dt',
          stage: 'execute',
          status: 'failed',
          started_at: '2026-12-03T15:00:00.000Z',
          failure_reason: 'runner_system_failure',
          trace: 'attempt 1 failed\n',
        },
        {
          id: 915,
          name: 'execute-dt',
          stage: 'execute',
          status: 'running',
          started_at: '2026-12-03T15:01:00.000Z',
          failure_reason: null,
          trace: 'attempt 2 running\n',
        },
      ],
    });
    const obsRetry = await adapter.observe({
      executionId: 'exec-gl-retry',
      config: makeConfig(),
      snapshot: makeSnapshot(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-valid' } },
      resources: [
        {
          kind: 'GITLAB_PIPELINE',
          platformHandle: `dtaas/runner:${retryParentId}`,
        },
      ],
      logCursor: null,
      unconfirmedScriptHandles: [],
    });
    expect(obsRetry).toMatchObject({
      isReachable: true,
      observedStatus: 'running',
      executeStartedAt: new Date('2026-12-03T15:01:00.000Z'),
    });

    // 4. Pagination past page 1 (>20 pipelines) + release() discovering and actively cancelling running pipeline
    for (let i = 0; i < 22; i += 1) {
      const pid = 700 + i;
      pipelines.set(pid, {
        id: pid,
        project_id: 77,
        status: 'success',
        variables: [{ key: 'DTAAS_EXECUTION_ID', value: `other-${i}` }],
        bridges: [],
        jobs: [],
      });
    }
    const targetPid = 799;
    pipelines.set(targetPid, {
      id: targetPid,
      project_id: 77,
      status: 'running',
      variables: [{ key: 'DTAAS_EXECUTION_ID', value: 'exec-gl-paged' }],
      bridges: [],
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
});

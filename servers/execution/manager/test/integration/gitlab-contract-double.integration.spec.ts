import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import type { NormalizedDtConfig } from '../../src/dt-configuration/index.js';
import {
  GitLabClient,
  GitLabComputeProviderAdapter,
  type ProviderResourceRef,
} from '../../src/provider-adapters/index.js';
import type { ComputeProviderSnapshot } from '../../src/provider-registry/index.js';
import { createIntegrationConfig, RUN_LIVE } from './support/live-env.js';

const describeLive = RUN_LIVE ? describe : describe.skip;

jest.setTimeout(20_000);

describeLive('GitLab HTTP contract double integration', () => {
  let server: http.Server;
  let baseUrl: string;
  let failNextPost = false;
  let pipelineStatus = 'running';
  let executeJobStatus = 'running';
  const executeStartedAt: string | null = '2026-12-05T12:00:05.000Z';
  let lastCreatedVariables: Array<Record<string, unknown>> = [];
  let traceContent = 'PREPARE_LINE\n';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const urlPath = url.pathname;

        if (
          req.method === 'GET' &&
          /^\/api\/v4\/projects\/[^/]+$/.test(urlPath)
        ) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ id: 42, path_with_namespace: 'group/dt-runner' }),
          );
          return;
        }

        if (req.method === 'POST' && urlPath.endsWith('/pipeline')) {
          const parsed = JSON.parse(rawBody) as {
            variables?: Array<Record<string, unknown>>;
          };
          lastCreatedVariables = parsed.variables ?? [];
          if (failNextPost) {
            failNextPost = false;
            res.socket?.destroy();
            return;
          }
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 701,
              status: pipelineStatus,
              created_at: new Date().toISOString(),
            }),
          );
          return;
        }

        if (
          req.method === 'GET' &&
          /\/pipelines\/\d+\/variables$/.test(urlPath)
        ) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify(
              lastCreatedVariables.map((v) => ({
                key: v.key,
                value: v.value,
              })),
            ),
          );
          return;
        }

        if (req.method === 'GET' && urlPath.endsWith('/pipelines')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify([
              {
                id: 701,
                status: pipelineStatus,
                created_at: new Date().toISOString(),
              },
            ]),
          );
          return;
        }

        if (req.method === 'GET' && /\/pipelines\/(701|702)$/.test(urlPath)) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 701, status: pipelineStatus }));
          return;
        }

        if (
          req.method === 'GET' &&
          /\/pipelines\/(701|702)\/jobs$/.test(urlPath)
        ) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify([
              {
                id: 9001,
                name: 'execute_dt',
                stage: 'execute',
                status: executeJobStatus,
                started_at: executeStartedAt,
              },
            ]),
          );
          return;
        }

        if (
          req.method === 'GET' &&
          /\/pipelines\/701\/bridges$/.test(urlPath)
        ) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify([
              {
                id: 801,
                name: 'trigger_dt',
                status: pipelineStatus,
                downstream_pipeline: {
                  id: 702,
                  status: pipelineStatus,
                },
              },
            ]),
          );
          return;
        }

        if (req.method === 'GET' && /\/jobs\/9001\/trace$/.test(urlPath)) {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(traceContent);
          return;
        }

        if (
          req.method === 'POST' &&
          /\/pipelines\/(701|702)\/cancel$/.test(urlPath)
        ) {
          pipelineStatus = 'canceled';
          executeJobStatus = 'canceled';
          traceContent += 'AFTER_SCRIPT_DRAINED\n';
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 701, status: 'canceled' }));
          return;
        }

        res.writeHead(404);
        res.end();
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('exercises ambiguous-send search recovery, execute-stage readiness, DTAAS_RUNTIME_CONFIG file var, trace incremental pull, and stop/drain/release', async () => {
    const cfgObj = createIntegrationConfig();
    const adapter = new GitLabComputeProviderAdapter(
      new GitLabClient(cfgObj),
      cfgObj,
    );
    const executionId = generateUuidV7();
    const resources: ProviderResourceRef[] = [];
    const snapshot: ComputeProviderSnapshot = {
      computeProviderId: generateUuidV7(),
      name: 'gl-double',
      providerKind: 'gitlab',
      config: { url: baseUrl, project: 'group/dt-runner', branch: 'main' },
      capabilities: {},
    };
    const cfg: NormalizedDtConfig = {
      schemaVersion: '0.1-alpha',
      metadata: { dtId: 'gl-dt', version: '1.0.0' },
      stagedArtifacts: [
        {
          name: 'dt-src',
          assetType: 'dt',
          mountPath: '/dt',
          source: {
            kind: 'git',
            uri: 'https://git.example.org/dt.git',
          },
        },
      ],
      runtimeConnections: [],
      runtimeParameters: { alpha: 42 },
      compute: {
        platform: 'GITLAB_CI',
        mode: 'ONE_OFF',
        timeouts: {
          stagingTimeoutSec: 60,
          maxRuntimeSec: 0,
          saveTimeoutSec: 30,
          terminateTimeoutSec: 30,
        },
      },
      rawDocument: {},
    };

    failNextPost = true;
    let markedMutation = false;
    const firstTry = await adapter.start({
      executionId,
      config: cfg,
      snapshot,
      resources,
      priorAttemptedMutation: false,
      firstAttemptAt: new Date(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-double' } },
      markAttemptedMutation: async () => {
        markedMutation = true;
      },
      recordResource: async (kind, platformHandle) => {
        resources.push({ kind, platformHandle });
      },
    });
    expect(markedMutation).toBe(true);
    expect(firstTry.outcome).toBe('unreachable');

    const recovery = await adapter.start({
      executionId,
      config: cfg,
      snapshot,
      resources,
      priorAttemptedMutation: true,
      firstAttemptAt: new Date(Date.now() - 5000),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-double' } },
      markAttemptedMutation: async () => {},
      recordResource: async (kind, platformHandle) => {
        resources.push({ kind, platformHandle });
      },
    });
    expect(recovery).toEqual({ outcome: 'started', phase: 'pending' });
    expect(resources[0]?.platformHandle).toBe('group/dt-runner:701');
    expect(
      lastCreatedVariables.find((v) => v.key === 'DTAAS_RUNTIME_CONFIG')
        ?.variable_type,
    ).toBe('file');

    const obsRunning = await adapter.observe({
      executionId,
      config: cfg,
      snapshot,
      resources,
      secrets: { compute_provider: { kind: 'token', token: 'glpat-double' } },
      unconfirmedScriptHandles: [],
    });
    expect(obsRunning.isReachable).toBe(true);
    if (obsRunning.isReachable) {
      expect(obsRunning.observedStatus).toBe('running');
      expect(obsRunning.outputChunks[0]?.content).toBe('PREPARE_LINE\n');
    }

    const stopRes = await adapter.stop({
      executionId,
      config: cfg,
      snapshot,
      resources,
      priorProvisionSucceeded: true,
      firstAttemptAt: new Date(),
      secrets: { compute_provider: { kind: 'token', token: 'glpat-double' } },
      stopTimeoutSec: 5,
      recordResource: async () => {},
    });
    expect(stopRes).toEqual({ outcome: 'stopped' });

    const finalObs = await adapter.observe({
      executionId,
      config: cfg,
      snapshot,
      resources,
      secrets: { compute_provider: { kind: 'token', token: 'glpat-double' } },
      logCursor: obsRunning.isReachable ? obsRunning.updatedLogCursor : null,
      unconfirmedScriptHandles: [],
    });
    expect(finalObs.isReachable).toBe(true);
    if (finalObs.isReachable) {
      expect(finalObs.observedStatus).toBe('ended');
      expect(finalObs.outputChunks[0]?.content).toBe('AFTER_SCRIPT_DRAINED\n');
    }
  });
});

import { describe, expect, it } from '@jest/globals';
import { AccessPolicy, HttpAuthzMapper } from '../../../src/auth/index.js';
import type { IConfig } from '../../../src/config/config.interface.js';
import type { IExecutionGrantService } from '../../../src/credentials/index.js';
import { DtConfigurationInterpreter } from '../../../src/dt-configuration/index.js';
import ExecutionJobWorker from '../../../src/executions/execution-job.worker.js';
import ExecutionReconciliationService from '../../../src/executions/execution-reconciliation.service.js';
import { ExecutionsService } from '../../../src/executions/index.js';
import ActionExecutionService from '../../../src/executions/tasks/action-execution.service.js';
import ExecutionObservationService from '../../../src/executions/tasks/execution-observation.service.js';
import ExecutionSecretResolver from '../../../src/executions/tasks/execution-secret.resolver.js';
import LifecycleScriptHandler from '../../../src/executions/tasks/lifecycle-script.handler.js';
import ProvisionHandler from '../../../src/executions/tasks/provision.handler.js';
import ReleaseHandler from '../../../src/executions/tasks/release.handler.js';
import StopHandler from '../../../src/executions/tasks/stop.handler.js';
import type {
  ExecutionDomainEvent,
  IExecutionEventPublisher,
} from '../../../src/mqtt/index.js';
import type {
  IComputeProviderAdapter,
  IComputeProviderAdapterRegistry,
  IProviderCapabilitiesLookup,
  ObservationResult,
} from '../../../src/provider-adapters/index.js';
import type {
  ComputeProviderRecord,
  IComputeProviderRegistry,
} from '../../../src/provider-registry/index.js';
import InMemoryExecutionRepository, {
  InMemoryExecutionUnitOfWork,
} from '../../support/in-memory-execution.repository.js';
import InMemoryJobQueue from '../../support/in-memory-job.queue.js';

const DOCKER_CONTINUOUS_YAML = `
---
schema: dtaas/dt/manifest/v1alpha1
id: shm-twin
version: "0.1.0"
mode: continuous
workingDir: /dt
lifecycle:
  execute: ["/dt/run.sh"]
  save: ["/dt/save.sh"]
  terminate: ["/dt/term.sh"]
---
schema: dtaas/dt/asset/v1alpha1
name: code
mode: stage
targetPath: /dt
source:
  type: inline
  files:
    run.sh: "sleep 60"
---
schema: dtaas/dt/infrastructure/v1alpha1
provider:
  scope: platform
  name: docker
image: python:3.12-slim
`.trim();

const GITLAB_YAML = `
---
schema: dtaas/dt/manifest/v1alpha1
id: gl-twin
version: "0.1.0"
mode: one_off
lifecycle:
  execute: ["./lifecycle/execute"]
---
schema: dtaas/dt/infrastructure/v1alpha1
provider:
  scope: platform
  name: gitlab
image: alpine:3.21
timeouts:
  maxRuntimeSec: 600
`.trim();

describe('ExecutionReconciliationService + ExecutionJobWorker + Tasks integration', () => {
  const alice = { sub: 'alice' };

  function harness(
    adapters: Record<'docker' | 'gitlab', IComputeProviderAdapter>,
  ) {
    const repo = new InMemoryExecutionRepository();
    const queue = new InMemoryJobQueue();
    const uow = new InMemoryExecutionUnitOfWork(repo, queue);
    const revoked = new Set<string>();
    const events: ExecutionDomainEvent[] = [];
    const clock = { now: () => new Date('2026-12-04T12:00:00.000Z') };

    const grantService: IExecutionGrantService = {
      createGrant: async (id) => ({ executionId: id, bindingKeys: [] }),
      resolveForExecution: async () => ({}),
      revokeGrant: async (id) => {
        revoked.add(id);
      },
    };
    const publisher: IExecutionEventPublisher = {
      publish: async (evt) => {
        events.push(evt);
      },
    };
    const config = {
      getExecutions: () => ({
        startDeadlineSec: 600,
        observeIntervalSec: 5,
        observeTimeoutSec: 15,
        abortGraceSec: 30,
        sweepIntervalMs: 2000,
        dockerDefaultStopTimeoutSec: 5,
        actionHeartbeatSec: 15,
        gitlabClockSkewSec: 60,
      }),
    } as unknown as IConfig;

    const adapterRegistry: IComputeProviderAdapterRegistry = {
      get: (kind) => adapters[kind],
    };
    const capabilitiesLookup: IProviderCapabilitiesLookup = {
      getCapabilities: (kind) => adapters[kind].capabilities,
    };

    const providerFor = (kind: 'docker' | 'gitlab'): ComputeProviderRecord => ({
      id:
        kind === 'docker'
          ? '0194b8c2-0000-7000-8000-000000000001'
          : '0194b8c2-0000-7000-8000-000000000002',
      name: kind,
      displayName: kind,
      ownerType: 'platform',
      ownerId: null,
      providerKind: kind,
      os: 'linux',
      arch: 'amd64',
      isContinuousSupported: kind === 'docker',
      maxJobDurationSec: 3600,
      priority: 0,
      capabilities: {},
      config:
        kind === 'docker'
          ? { url: 'http://docker:2375', defaultUser: '1000:1000' }
          : { url: 'https://gitlab.example.org', project: 'dtaas/runner' },
      credentialMetadataId: null,
      managedBy: 'config',
      status: 'ready',
      deletingAt: null,
      createdAt: '2026-12-04T12:00:00.000Z',
      updatedAt: '2026-12-04T12:00:00.000Z',
    });

    const providerRegistry: IComputeProviderRegistry = {
      selectForExecution: async (_c, req) =>
        providerFor(
          req.infrastructure.provider?.name === 'gitlab' ? 'gitlab' : 'docker',
        ),
      findById: async () => undefined,
      isActive: async () => true,
    };

    const reconciler = new ExecutionReconciliationService(
      repo,
      uow,
      capabilitiesLookup,
      config,
      clock,
    );
    const secretResolver = new ExecutionSecretResolver(grantService);
    const actionService = new ActionExecutionService(
      uow,
      secretResolver,
      [
        new ProvisionHandler(adapterRegistry),
        new LifecycleScriptHandler(adapterRegistry),
        new StopHandler(adapterRegistry, config),
        new ReleaseHandler(adapterRegistry),
      ],
      config,
      clock,
    );
    const observationService = new ExecutionObservationService(
      adapterRegistry,
      secretResolver,
      repo,
      uow,
      config,
      clock,
    );
    const worker = new ExecutionJobWorker(
      queue,
      actionService,
      observationService,
      reconciler,
      publisher,
      grantService,
    );
    void worker.onApplicationBootstrap();

    const service = new ExecutionsService(
      repo,
      uow,
      new DtConfigurationInterpreter(),
      providerRegistry,
      grantService,
      new AccessPolicy(),
      new HttpAuthzMapper(),
      reconciler,
      clock,
    );

    const sweepDueObservations = async (limit: number): Promise<void> => {
      await uow.run(async ({ executions, outbox }) => {
        const claimed = await executions.claimDueObservations(limit);
        for (const item of claimed) {
          await outbox.enqueueObservation({
            executionId: item.executionId,
            computeProviderId: item.computeProviderId,
          });
        }
      });
    };

    return {
      repo,
      queue,
      revoked,
      events,
      reconciler,
      worker,
      service,
      sweepDueObservations,
    };
  }

  it('drives Docker continuous lifecycle (start -> save -> terminate -> stop -> drain -> release -> terminated -> grant revoke)', async () => {
    let containerRunning = true;
    const dockerAdapter: IComputeProviderAdapter = {
      kind: 'docker',
      capabilities: {
        supportsContinuous: true,
        supportsLifecycleScripts: true,
        supportsResourceLimits: true,
      },
      start: async (ctx) => {
        await ctx.markAttemptedMutation();
        await ctx.recordResource(
          'DOCKER_CONTAINER',
          `dtaas-exec-${ctx.executionId}`,
        );
        return { outcome: 'started', phase: 'running' };
      },
      observe: async () => ({
        isReachable: true,
        observedStatus: containerRunning ? 'running' : 'ended',
        exitCode: containerRunning ? undefined : 0,
        outputChunks: [
          {
            source: 'execute',
            content: containerRunning ? 'tick' : 'shutdown complete',
          },
        ],
        activeLifecycleScriptHandles: [],
      }),
      runScript: async (ctx) => {
        await ctx.recordScriptHandle(`${ctx.phase}-h1`);
        return {
          outcome: 'completed',
          exitCode: 0,
          output: `${ctx.phase} ok\n`,
        };
      },
      stop: async () => {
        containerRunning = false;
        return { outcome: 'stopped' };
      },
      release: async (ctx) => ({
        outcome: 'released',
        releasedHandles: ctx.resources.map((r) => r.platformHandle),
      }),
    };

    const dummyGitlab: IComputeProviderAdapter = {
      kind: 'gitlab',
      capabilities: {
        supportsContinuous: false,
        supportsLifecycleScripts: false,
        supportsResourceLimits: false,
      },
      start: async () => ({ outcome: 'started', phase: 'pending' }),
      observe: async () => ({
        isReachable: true,
        observedStatus: 'pending',
        outputChunks: [],
        activeLifecycleScriptHandles: [],
      }),
      stop: async () => ({ outcome: 'stopped' }),
      release: async () => ({ outcome: 'released', releasedHandles: [] }),
    };

    const h = harness({ docker: dockerAdapter, gitlab: dummyGitlab });
    const created = await h.service.requestStart(alice, DOCKER_CONTINUOUS_YAML);
    await h.queue.drainAll();

    expect(h.repo.getExecution(created.id)?.status).toBe('running');

    await h.service.requestSave(alice, created.id);
    await h.queue.drainAll();

    // Terminate -> drives terminate script -> stop -> final drain observe -> release -> terminated + grant revoke
    h.repo.advanceMs(1000);
    await h.service.requestTermination(alice, created.id);
    await h.queue.drainAll();
    // Simulate due observe tick triggered after stop/drain/checkEnv
    for (let i = 0; i < 8; i++) {
      h.repo.advanceMs(25);
      const obs = h.repo.getObservation(created.id);
      if (obs?.observeAt) {
        if (obs.observeAt.getTime() > Date.now()) {
          h.repo.setNow(obs.observeAt);
        }
        await h.sweepDueObservations(10);
        h.repo.advanceMs(25);
        await h.queue.drainAll();
      }
      if (h.repo.getExecution(created.id)?.status === 'terminated') break;
    }

    const details = await h.service.getExecution(alice, created.id);
    expect(details.status).toBe('terminated');
    expect(details.releaseState).toBe('released');
    expect(h.revoked.has(created.id)).toBe(true);
    expect(details.actions.map((a) => a.kind)).toEqual([
      'provision',
      'save',
      'terminate',
      'stop',
      'release',
    ]);
    expect(details.output.map((o) => `${o.source}:${o.content}`)).toContain(
      'save:save ok\n',
    );
    expect(details.output.map((o) => `${o.source}:${o.content}`)).toContain(
      'execute:shutdown complete',
    );
    expect(
      h.events.some(
        (e) =>
          e.eventType === 'execution.save_updated' &&
          e.save.status === 'succeeded',
      ),
    ).toBe(true);
  });

  it('cancels pending action before enqueueing replacement action within the same transaction', async () => {
    const dockerAdapter: IComputeProviderAdapter = {
      kind: 'docker',
      capabilities: {
        supportsContinuous: true,
        supportsLifecycleScripts: true,
        supportsResourceLimits: true,
      },
      start: async (ctx) => {
        await ctx.markAttemptedMutation();
        await ctx.recordResource(
          'DOCKER_CONTAINER',
          `dtaas-exec-${ctx.executionId}`,
        );
        return { outcome: 'started', phase: 'running' };
      },
      observe: async () => ({
        isReachable: true,
        observedStatus: 'running',
        outputChunks: [],
        activeLifecycleScriptHandles: [],
      }),
      runScript: async () => ({
        outcome: 'completed',
        exitCode: 0,
        output: 'ok',
      }),
      stop: async () => ({ outcome: 'stopped' }),
      release: async () => ({ outcome: 'released', releasedHandles: [] }),
    };

    const h = harness({ docker: dockerAdapter, gitlab: dockerAdapter });
    const created = await h.service.requestStart(alice, DOCKER_CONTINUOUS_YAML);
    await h.queue.drainAll();

    // Advance time past provision finish so observation establishes fresh running facts
    h.repo.advanceMs(100);
    await h.sweepDueObservations(10);
    await h.queue.drainAll();

    // Enqueue a pending save (do not drain) and request terminate in the same pass
    const pendingSave = await h.service.requestSave(alice, created.id);
    h.queue.operationLog.length = 0;

    await h.service.requestTermination(alice, created.id);

    expect(h.queue.operationLog.length).toBeGreaterThanOrEqual(2);
    expect(h.queue.operationLog[0]).toEqual({
      op: 'cancel',
      actionId: pendingSave.actionId,
    });
    expect(h.queue.operationLog[1]?.op).toBe('enqueue');
    const cancelledSave = h.repo
      .getActions(created.id)
      .find((a) => a.id === pendingSave.actionId);
    expect(cancelledSave?.cancelledAt).not.toBeNull();
  });

  it('drives GitLab one-off starting -> pending -> running -> completed -> release and handles dead-letter crash recovery', async () => {
    let obsPhase = 0;
    const obsSteps: ObservationResult[] = [
      {
        isReachable: true,
        observedStatus: 'pending',
        outputChunks: [{ source: 'create-env', content: 'creating' }],
        activeLifecycleScriptHandles: [],
      },
      {
        isReachable: true,
        observedStatus: 'running',
        executeStartedAt: new Date('2026-12-04T12:00:10.000Z'),
        outputChunks: [{ source: 'execute-dt', content: 'running step' }],
        activeLifecycleScriptHandles: [],
      },
      {
        isReachable: true,
        observedStatus: 'ended',
        executeStartedAt: new Date('2026-12-04T12:00:10.000Z'),
        exitCode: 0,
        endReason: 'exited',
        outputChunks: [{ source: 'clean-env', content: 'done' }],
        activeLifecycleScriptHandles: [],
      },
    ];

    const gitlabAdapter: IComputeProviderAdapter = {
      kind: 'gitlab',
      capabilities: {
        supportsContinuous: false,
        supportsLifecycleScripts: false,
        supportsResourceLimits: false,
      },
      start: async (ctx) => {
        await ctx.markAttemptedMutation();
        await ctx.recordResource('GITLAB_PIPELINE', 'dtaas/runner:55');
        return { outcome: 'started', phase: 'pending' };
      },
      observe: async () => obsSteps[Math.min(obsPhase++, obsSteps.length - 1)],
      stop: async () => ({ outcome: 'stopped' }),
      release: async (ctx) => ({
        outcome: 'released',
        releasedHandles: ctx.resources.map((r) => r.platformHandle),
      }),
    };

    const dummyDocker: IComputeProviderAdapter = {
      kind: 'docker',
      capabilities: {
        supportsContinuous: true,
        supportsLifecycleScripts: true,
        supportsResourceLimits: true,
      },
      start: async () => ({ outcome: 'started', phase: 'running' }),
      observe: async () => ({
        isReachable: true,
        observedStatus: 'running',
        outputChunks: [],
        activeLifecycleScriptHandles: [],
      }),
      stop: async () => ({ outcome: 'stopped' }),
      release: async () => ({ outcome: 'released', releasedHandles: [] }),
    };

    const h = harness({ docker: dummyDocker, gitlab: gitlabAdapter });
    const created = await h.service.requestStart(alice, GITLAB_YAML);

    // Simulate worker dead-letter on first provision job (crash before startAction)
    const deadActionId = h.queue.actions.shift()!.actionId;
    await h.worker.handleDeadLetter({
      sourceQueue: 'execution-dead',
      data: { actionId: deadActionId, executionId: created.id },
    });
    expect(h.repo.getActions(created.id)[0]?.status).toBe('interrupted');

    // Reconciler automatically queued a retry provision attempt; run to completion
    for (let i = 0; i < 8; i++) {
      h.repo.advanceMs(25);
      await h.queue.drainAll();
      const obs = h.repo.getObservation(created.id);
      if (obs?.observeAt) {
        h.repo.setNow(obs.observeAt.getTime() + 10);
        await h.sweepDueObservations(10);
      }
      h.repo.advanceMs(25);
      await h.queue.drainAll();
    }

    const finalDetails = await h.service.getExecution(alice, created.id);
    expect(finalDetails.status).toBe('completed');
    expect(finalDetails.releaseState).toBe('released');
    expect(finalDetails.outcome?.reason).toBe('exited');
    expect(h.revoked.has(created.id)).toBe(true);
  });
});

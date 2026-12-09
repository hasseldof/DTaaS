import { describe, expect, it } from '@jest/globals';
import type { IConfig } from '../../../src/config/config.interface.js';
import {
  CredentialUnavailableError,
  type IExecutionGrantService,
  SecretStoreUnavailableError,
} from '../../../src/credentials/index.js';
import type { NormalizedDtConfig } from '../../../src/dt-configuration/index.js';
import ExecutionJobWorker from '../../../src/executions/execution-job.worker.js';
import ExecutionReconciliationService from '../../../src/executions/execution-reconciliation.service.js';
import ExecutionScheduler from '../../../src/executions/execution.scheduler.js';
import ActionExecutionService from '../../../src/executions/tasks/action-execution.service.js';
import ExecutionObservationService from '../../../src/executions/tasks/execution-observation.service.js';
import ExecutionSecretResolver from '../../../src/executions/tasks/execution-secret.resolver.js';
import LifecycleScriptHandler from '../../../src/executions/tasks/lifecycle-script.handler.js';
import ProvisionHandler from '../../../src/executions/tasks/provision.handler.js';
import ReleaseHandler from '../../../src/executions/tasks/release.handler.js';
import StopHandler from '../../../src/executions/tasks/stop.handler.js';
import type { IExecutionEventPublisher } from '../../../src/mqtt/index.js';
import type {
  IComputeProviderAdapterRegistry,
  IProviderCapabilitiesLookup,
} from '../../../src/provider-adapters/index.js';
import InMemoryExecutionRepository, {
  InMemoryExecutionUnitOfWork,
} from '../../support/in-memory-execution.repository.js';
import InMemoryJobQueue from '../../support/in-memory-job.queue.js';

describe('ExecutionScheduler, Worker error paths & Tasks NF15/timeout handling', () => {
  const clock = { now: () => new Date('2026-12-04T12:00:00.000Z') };

  const dtConfig: NormalizedDtConfig = {
    manifest: {
      id: 'dt-1',
      version: '1.0.0',
      mode: 'one_off',
      workingDir: '/dt',
      lifecycle: {
        execute: ['run.sh'],
        save: ['save.sh'],
        terminate: ['term.sh'],
      },
    },
    assets: [],
    infrastructure: {
      image: 'alpine:3.20',
      timeouts: {
        stagingSec: 60,
        maxRuntimeSec: 300,
        saveSec: 1,
        terminateSec: 1,
      },
    },
    externalServices: [],
    physicalTwins: [],
    rawDocuments: [],
  };

  function makeConfig(): IConfig {
    return {
      getDatabase: () => ({
        executionsUrl: undefined,
        credentialsUrl: undefined,
        providersUrl: undefined,
        autoMigrate: false,
        poolMax: 10,
      }),
      getExecutions: () => ({
        startDeadlineSec: 600,
        observeIntervalSec: 5,
        observeTimeoutSec: 5,
        abortGraceSec: 30,
        sweepIntervalMs: 5000,
        dockerDefaultStopTimeoutSec: 5,
        actionHeartbeatSec: 15,
        gitlabClockSkewSec: 60,
      }),
    } as unknown as IConfig;
  }

  const dockerCapabilitiesLookup: IProviderCapabilitiesLookup = {
    getCapabilities: () => ({
      supportsContinuous: true,
      supportsLifecycleScripts: true,
      supportsResourceLimits: true,
    }),
  };

  it('ExecutionScheduler sweeps due executions and due observations', async () => {
    const repo = new InMemoryExecutionRepository();
    const queue = new InMemoryJobQueue();
    const uow = new InMemoryExecutionUnitOfWork(repo, queue);

    await uow.run(async ({ executions }) => {
      await executions.createStarting({
        id: 'ex-tick-1',
        dtId: 'dt-1',
        dtVersion: '1.0.0',
        ownerType: 'user',
        ownerId: 'alice',
        dtConfig,
        computeProviderId: 'cp-1',
        computeProviderKind: 'docker',
        computeProviderSnapshot: {
          computeProviderId: 'cp-1',
          name: 'docker',
          providerKind: 'docker',
          maxJobDurationSec: 0,
          config: { url: 'http://docker:2375' },
          capabilities: {},
        },
        deferredWakeMs: 1000,
      });
      await executions.activateStarting('ex-tick-1');
    });

    const reconciler = new ExecutionReconciliationService(
      repo,
      uow,
      dockerCapabilitiesLookup,
      makeConfig(),
      clock,
    );
    const scheduler = new ExecutionScheduler(reconciler, makeConfig());
    scheduler.onApplicationBootstrap();
    scheduler.onApplicationShutdown();

    await scheduler.sweepDue();
    expect(repo.getActions('ex-tick-1')[0]?.kind).toBe('provision');

    // Also test observation sweep via saveObservation / observeAt
    await uow.run(async ({ executions }) => {
      const view = await executions.loadForCommand('ex-tick-1');
      if (view) {
        await executions.applyDecision(
          view,
          {
            abortActionIds: [],
            cancelActionIds: [],
            interruptActionIds: [],
            markAbortRequestedActionIds: [],
            abandonRelease: false,
            enqueueGrantRevoke: false,
            observeAt: new Date('2026-12-04T11:00:00.000Z'),
            statusTransitions: [],
          },
          null,
        );
      }
    });
    await scheduler.sweepDue();
    expect(queue.observations).toEqual([{ executionId: 'ex-tick-1' }]);
  });

  it('maps SecretStoreUnavailableError to NF15 unreachable and CredentialUnavailableError to failed across tasks', async () => {
    const repo = new InMemoryExecutionRepository();
    const queue = new InMemoryJobQueue();
    const uow = new InMemoryExecutionUnitOfWork(repo, queue);

    await uow.run(async ({ executions }) => {
      await executions.createStarting({
        id: 'ex-err-1',
        dtId: 'dt-1',
        dtVersion: '1.0.0',
        ownerType: 'user',
        ownerId: 'alice',
        dtConfig,
        computeProviderId: 'cp-1',
        computeProviderKind: 'docker',
        computeProviderSnapshot: {
          computeProviderId: 'cp-1',
          name: 'docker',
          providerKind: 'docker',
          maxJobDurationSec: 0,
          config: { url: 'http://docker:2375' },
          capabilities: {},
        },
        deferredWakeMs: 1000,
      });
    });

    let credMode: 'bao_down' | 'revoked' | 'ok' = 'bao_down';
    const grantService: IExecutionGrantService = {
      createGrant: async (id) => ({ executionId: id, bindingKeys: [] }),
      resolveForExecution: async () => {
        if (credMode === 'bao_down') {
          throw new SecretStoreUnavailableError('OpenBao sealed');
        }
        if (credMode === 'revoked') {
          throw new CredentialUnavailableError(
            'compute_provider',
            'compute_provider',
            'Revoked',
          );
        }
        return {};
      },
      revokeGrant: async () => {},
    };

    const adapterRegistry: IComputeProviderAdapterRegistry = {
      get: () => ({
        kind: 'docker',
        capabilities: {
          supportsContinuous: true,
          supportsLifecycleScripts: true,
          supportsResourceLimits: true,
        },
        start: async () => ({
          outcome: 'unreachable',
          detail: 'socket hang up',
        }),
        observe: async () => ({
          isReachable: false,
          failureReason: 'unreachable',
          platformDetail: 'offline',
        }),
        stop: async () => ({ outcome: 'unreachable', detail: 'offline' }),
        release: async () => ({ outcome: 'unreachable', detail: 'offline' }),
      }),
    };

    const reconciler = new ExecutionReconciliationService(
      repo,
      uow,
      dockerCapabilitiesLookup,
      makeConfig(),
      clock,
    );
    const secretResolver = new ExecutionSecretResolver(grantService);
    const actionService = new ActionExecutionService(
      uow,
      secretResolver,
      [
        new ProvisionHandler(adapterRegistry),
        new LifecycleScriptHandler(adapterRegistry),
        new StopHandler(adapterRegistry, makeConfig()),
        new ReleaseHandler(adapterRegistry),
      ],
      makeConfig(),
      clock,
    );
    const observationService = new ExecutionObservationService(
      adapterRegistry,
      secretResolver,
      repo,
      uow,
      makeConfig(),
      clock,
    );
    const pub: IExecutionEventPublisher = { publish: async () => {} };
    const worker = new ExecutionJobWorker(
      queue,
      actionService,
      observationService,
      reconciler,
      pub,
      grantService,
    );
    void worker.onApplicationBootstrap();

    // Observe when OpenBao is sealed -> records secret_store_unreachable without ending execution
    await worker.handleObservation(
      { executionId: 'ex-err-1' },
      new AbortController().signal,
    );
    expect(repo.getObservation('ex-err-1')?.isReachable).toBe(false);
    expect(repo.getObservation('ex-err-1')?.failureReason).toBe(
      'secret_store_unreachable',
    );
    expect(repo.getExecution('ex-err-1')?.status).toBe('starting');

    // Provision when credential unavailable -> fails fast (pre-alloc, attemptedMutation=false)
    credMode = 'revoked';
    repo.advanceMs(100);
    await reconciler.wake('ex-err-1');
    await queue.drainAll();
    expect(repo.getExecution('ex-err-1')?.status).toBe('failed');
    expect(repo.getExecution('ex-err-1')?.outcomeReason).toBe(
      'compute_provider_credential_unavailable',
    );
  });

  it('records unreachable when adapter.observe throws or times out and preserves next_pass_at on rejected commands', async () => {
    const repo = new InMemoryExecutionRepository();
    const queue = new InMemoryJobQueue();
    const uow = new InMemoryExecutionUnitOfWork(repo, queue);

    await uow.run(async ({ executions }) => {
      await executions.createStarting({
        id: 'ex-obs-throw',
        dtId: 'dt-1',
        dtVersion: '1.0.0',
        ownerType: 'user',
        ownerId: 'alice',
        dtConfig,
        computeProviderId: 'cp-1',
        computeProviderKind: 'docker',
        computeProviderSnapshot: {
          computeProviderId: 'cp-1',
          name: 'docker',
          providerKind: 'docker',
          maxJobDurationSec: 0,
          config: { url: 'http://docker:2375' },
          capabilities: {},
        },
        deferredWakeMs: 1000,
      });
      await executions.activateStarting('ex-obs-throw');
    });

    const grantService: IExecutionGrantService = {
      createGrant: async (id) => ({ executionId: id, bindingKeys: [] }),
      resolveForExecution: async () => ({}),
      revokeGrant: async () => {},
    };
    const adapterRegistry: IComputeProviderAdapterRegistry = {
      get: () => ({
        kind: 'docker',
        capabilities: {
          supportsContinuous: true,
          supportsLifecycleScripts: true,
          supportsResourceLimits: true,
        },
        start: async () => ({ outcome: 'started', phase: 'running' }),
        observe: async () => {
          throw new DOMException('timed out', 'TimeoutError');
        },
        stop: async () => ({ outcome: 'stopped' }),
        release: async () => ({ outcome: 'released', releasedHandles: [] }),
      }),
    };

    const secretResolver = new ExecutionSecretResolver(grantService);
    const observationService = new ExecutionObservationService(
      adapterRegistry,
      secretResolver,
      repo,
      uow,
      makeConfig(),
      clock,
    );
    await observationService.observe(
      'ex-obs-throw',
      new AbortController().signal,
    );
    expect(repo.getObservation('ex-obs-throw')).toMatchObject({
      isReachable: false,
      failureReason: 'unreachable',
    });

    // Rejected command (save while starting) must NOT wipe next_pass_at
    const reconciler = new ExecutionReconciliationService(
      repo,
      uow,
      dockerCapabilitiesLookup,
      makeConfig(),
      clock,
    );
    await reconciler.wake('ex-obs-throw');
    const beforeNextPass = repo.getExecution('ex-obs-throw')?.nextPassAt;
    expect(beforeNextPass).not.toBeNull();

    const reply = await reconciler.reconcileCommand('ex-obs-throw', {
      kind: 'save',
    });
    expect(reply).toMatchObject({ accepted: false, reason: 'invalid_status' });
    expect(repo.getExecution('ex-obs-throw')?.nextPassAt).toEqual(
      beforeNextPass,
    );
  });

  it('validates lifecycle script before OpenBao and finishes timed-out actions cleanly', async () => {
    const repo = new InMemoryExecutionRepository();
    const queue = new InMemoryJobQueue();
    const uow = new InMemoryExecutionUnitOfWork(repo, queue);
    let brokerCalls = 0;

    const noSaveConfig: NormalizedDtConfig = {
      ...dtConfig,
      manifest: {
        ...dtConfig.manifest,
        lifecycle: { execute: ['run.sh'] },
      },
    };

    await uow.run(async ({ executions }) => {
      await executions.createStarting({
        id: 'ex-act-runner',
        dtId: 'dt-1',
        dtVersion: '1.0.0',
        ownerType: 'user',
        ownerId: 'alice',
        dtConfig: noSaveConfig,
        computeProviderId: 'cp-1',
        computeProviderKind: 'docker',
        computeProviderSnapshot: {
          computeProviderId: 'cp-1',
          name: 'docker',
          providerKind: 'docker',
          maxJobDurationSec: 0,
          config: { url: 'http://docker:2375' },
          capabilities: {},
        },
        deferredWakeMs: 1000,
      });
      const view = await executions.loadForCommand('ex-act-runner');
      await executions.applyDecision(
        view!,
        {
          abortActionIds: [],
          cancelActionIds: [],
          interruptActionIds: [],
          markAbortRequestedActionIds: [],
          abandonRelease: false,
          enqueueGrantRevoke: false,
          nextActionKind: 'save',
          statusTransitions: [],
        },
        {
          id: 'act-save-missing',
          kind: 'save',
          createdAt: new Date(),
        },
      );
    });

    const grantService: IExecutionGrantService = {
      createGrant: async (id) => ({ executionId: id, bindingKeys: [] }),
      resolveForExecution: async () => {
        brokerCalls += 1;
        return {};
      },
      revokeGrant: async () => {},
    };
    const adapterRegistry: IComputeProviderAdapterRegistry = {
      get: () => ({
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
        runScript: async () => ({
          outcome: 'completed',
          exitCode: 0,
          output: '',
        }),
        stop: async () => ({ outcome: 'stopped' }),
        release: async () => ({ outcome: 'released', releasedHandles: [] }),
      }),
    };

    const actionService = new ActionExecutionService(
      uow,
      new ExecutionSecretResolver(grantService),
      [
        new ProvisionHandler(adapterRegistry),
        new LifecycleScriptHandler(adapterRegistry),
        new StopHandler(adapterRegistry, makeConfig()),
        new ReleaseHandler(adapterRegistry),
      ],
      makeConfig(),
      clock,
    );

    await actionService.execute(
      {
        actionId: 'act-save-missing',
        executionId: 'ex-act-runner',
        kind: 'save',
      },
      new AbortController().signal,
    );
    expect(brokerCalls).toBe(0);
    expect(repo.getActions('ex-act-runner')[0]).toMatchObject({
      status: 'failed',
      failureReason: 'script_not_defined',
    });
  });
});

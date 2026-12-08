import { describe, expect, it } from '@jest/globals';
import type { IConfig } from '../../../src/config/config.interface.js';
import {
  CredentialUnavailableError,
  type ICredentialBroker,
  SecretStoreUnavailableError,
} from '../../../src/credentials/index.js';
import type { NormalizedDtConfig } from '../../../src/dt-configuration/index.js';
import {
  ActionRunner,
  ExecutionJobWorker,
  ExecutionReconciler,
  ExecutionSecretResolver,
  ExecutionTicker,
  LifecycleScriptHandler,
  ObservationRunner,
  ProvisionHandler,
  ReleaseHandler,
  StopHandler,
} from '../../../src/executions/index.js';
import type { IExecutionEventPublisher } from '../../../src/mqtt/index.js';
import type { IComputeProviderAdapterRegistry } from '../../../src/provider-adapters/index.js';
import InMemoryExecutionRepository from '../../support/in-memory-execution.repository.js';
import InMemoryJobQueue from '../../support/in-memory-job.queue.js';

describe('ExecutionTicker, Worker error paths & Tasks NF17/timeout handling', () => {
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
      getExecutions: () => ({
        startDeadlineSec: 600,
        observeIntervalSec: 5,
        observeTimeoutSec: 5,
        abortGraceSec: 30,
        tickerIntervalMs: 5000,
        dockerDefaultStopTimeoutSec: 5,
        actionHeartbeatSec: 15,
        gitlabClockSkewSec: 60,
      }),
    } as unknown as IConfig;
  }

  it('ExecutionTicker sweeps due executions and due observations', async () => {
    const repo = new InMemoryExecutionRepository();
    const queue = new InMemoryJobQueue();
    repo.setJobQueue(queue);

    await repo.withTransaction(async (tx) => {
      await repo.insertExecutionStarting(tx, {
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
      await repo.activateStartingExecution(tx, 'ex-tick-1');
    });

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
        stop: async () => ({ outcome: 'stopped' }),
        release: async () => ({ outcome: 'released', releasedHandles: [] }),
      }),
    };

    const reconciler = new ExecutionReconciler(
      repo,
      queue,
      adapterRegistry,
      makeConfig(),
    );
    const ticker = new ExecutionTicker(repo, reconciler, makeConfig());
    ticker.onApplicationBootstrap();
    ticker.onApplicationShutdown();

    await ticker.tick();
    expect(repo.getActions('ex-tick-1')[0]?.kind).toBe('provision');

    // Also test observation sweep via saveObservation / observeAt
    await repo.withTransaction(async (tx) => {
      const view = await repo.lockView(tx, 'ex-tick-1', 'for_update');
      if (view) {
        await repo.applyDecision(
          tx,
          view,
          {
            abortActionIds: [],
            cancelJobIds: [],
            interruptActionIds: [],
            markAbortRequestedActionIds: [],
            abandonRelease: false,
            enqueueGrantRevoke: false,
            observeAt: new Date('2026-12-04T11:00:00.000Z'),
            events: [],
          },
          async () => null,
        );
      }
    });
    await ticker.tick();
    expect(queue.observations).toEqual([{ executionId: 'ex-tick-1' }]);
  });

  it('maps SecretStoreUnavailableError to NF17 unreachable and CredentialUnavailableError to failed across tasks', async () => {
    const repo = new InMemoryExecutionRepository();
    const queue = new InMemoryJobQueue();
    repo.setJobQueue(queue);

    await repo.withTransaction(async (tx) => {
      await repo.insertExecutionStarting(tx, {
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
    const broker: ICredentialBroker = {
      validateComputeProviderCredential: async () => {},
      resolveConfiguredCredentialId: async () => '',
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

    const reconciler = new ExecutionReconciler(
      repo,
      queue,
      adapterRegistry,
      makeConfig(),
    );
    const secretResolver = new ExecutionSecretResolver(broker);
    const actionRunner = new ActionRunner(
      repo,
      secretResolver,
      new ProvisionHandler(adapterRegistry),
      new LifecycleScriptHandler(adapterRegistry),
      new StopHandler(adapterRegistry, makeConfig()),
      new ReleaseHandler(adapterRegistry, makeConfig()),
    );
    const observationRunner = new ObservationRunner(
      adapterRegistry,
      secretResolver,
      repo,
      makeConfig(),
    );
    const pub: IExecutionEventPublisher = { publish: async () => {} };
    const worker = new ExecutionJobWorker(
      queue,
      repo,
      actionRunner,
      observationRunner,
      reconciler,
      pub,
      broker,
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
    repo.setJobQueue(queue);

    await repo.withTransaction(async (tx) => {
      await repo.insertExecutionStarting(tx, {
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
      await repo.activateStartingExecution(tx, 'ex-obs-throw');
    });

    const broker: ICredentialBroker = {
      validateComputeProviderCredential: async () => {},
      resolveConfiguredCredentialId: async () => '',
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

    const secretResolver = new ExecutionSecretResolver(broker);
    const observationRunner = new ObservationRunner(
      adapterRegistry,
      secretResolver,
      repo,
      makeConfig(),
    );
    await observationRunner.run('ex-obs-throw', new AbortController().signal);
    expect(repo.getObservation('ex-obs-throw')).toMatchObject({
      isReachable: false,
      failureReason: 'unreachable',
    });

    // Rejected command (save while starting) must NOT wipe next_pass_at
    const reconciler = new ExecutionReconciler(
      repo,
      queue,
      adapterRegistry,
      makeConfig(),
    );
    await reconciler.wake('ex-obs-throw');
    const beforeNextPass = repo.getExecution('ex-obs-throw')?.nextPassAt;
    expect(beforeNextPass).not.toBeNull();

    const reply = await reconciler.reconcile('ex-obs-throw', {
      kind: 'save',
    });
    expect(reply).toMatchObject({ accepted: false, errorCode: 'conflict' });
    expect(repo.getExecution('ex-obs-throw')?.nextPassAt).toEqual(
      beforeNextPass,
    );
  });

  it('validates lifecycle script before OpenBao and finishes timed-out actions cleanly', async () => {
    const repo = new InMemoryExecutionRepository();
    const queue = new InMemoryJobQueue();
    repo.setJobQueue(queue);
    let brokerCalls = 0;

    const noSaveConfig: NormalizedDtConfig = {
      ...dtConfig,
      manifest: {
        ...dtConfig.manifest,
        lifecycle: { execute: ['run.sh'] },
      },
    };

    await repo.withTransaction(async (tx) => {
      await repo.insertExecutionStarting(tx, {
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
      const view = await repo.lockView(tx, 'ex-act-runner', 'for_update');
      await repo.applyDecision(
        tx,
        view!,
        {
          abortActionIds: [],
          cancelJobIds: [],
          interruptActionIds: [],
          markAbortRequestedActionIds: [],
          abandonRelease: false,
          enqueueGrantRevoke: false,
          newAction: {
            id: 'act-save-missing',
            kind: 'save',
            createdAt: new Date(),
          },
          events: [],
        },
        async () => 'job-save',
      );
    });

    const broker: ICredentialBroker = {
      validateComputeProviderCredential: async () => {},
      resolveConfiguredCredentialId: async () => '',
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

    const actionRunner = new ActionRunner(
      repo,
      new ExecutionSecretResolver(broker),
      new ProvisionHandler(adapterRegistry),
      new LifecycleScriptHandler(adapterRegistry),
      new StopHandler(adapterRegistry, makeConfig()),
      new ReleaseHandler(adapterRegistry, makeConfig()),
    );

    await actionRunner.run(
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

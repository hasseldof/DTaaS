import { describe, expect, it } from '@jest/globals';
import { AccessPolicy, HttpAuthzMapper } from '../../../src/auth/index.js';
import type { IConfig } from '../../../src/config/config.interface.js';
import type { ICredentialBroker } from '../../../src/credentials/index.js';
import { DtConfigurationInterpreter } from '../../../src/dt-configuration/index.js';
import {
  ExecutionReconciler,
  ExecutionsService,
} from '../../../src/executions/index.js';
import type { IComputeProviderAdapterRegistry } from '../../../src/provider-adapters/index.js';
import type {
  ComputeProviderRecord,
  IComputeProviderRegistry,
} from '../../../src/provider-registry/index.js';
import InMemoryExecutionRepository from '../../support/in-memory-execution.repository.js';
import InMemoryJobQueue from '../../support/in-memory-job.queue.js';

const VALID_YAML = `
schemaVersion: "0.1-alpha"
metadata:
  dtId: test-twin
  version: "1.0.0"
assets:
  items:
    - name: code
      assetType: dt
      mode: inline
`.trim();

// Fix inline valid YAML for schemaVersion 0.1-alpha
const DOCKER_YAML = `
schemaVersion: "0.1-alpha"
metadata:
  dtId: test-twin
  version: "1.0.0"
assets:
  items:
    - name: code
      assetType: dt
      mode: stage
      mountPath: /dt
      store:
        type: inline
        files:
          run.sh: "echo ok"
  lifecycle:
    execute: ["/dt/run.sh"]
infrastructure:
  platform: DOCKER
  mode: ONE_OFF
  runtimeImage: alpine:3.20
`.trim();

describe('ExecutionsService (2-step Start Saga & anti-enumeration)', () => {
  const alice = { sub: 'alice' };
  const bob = { sub: 'bob' };

  const provider: ComputeProviderRecord = {
    id: '0194b8c2-0000-7000-8000-000000000099',
    name: 'local-docker',
    displayName: 'Local Docker',
    ownerType: 'platform',
    ownerId: null,
    providerKind: 'docker',
    os: 'linux',
    arch: 'amd64',
    isContinuousSupported: true,
    maxJobDurationSec: 0,
    priority: 0,
    capabilities: {},
    config: { url: 'http://docker:2375', defaultUser: '1000:1000' },
    credentialMetadataId: null,
    managedBy: 'config',
    status: 'ready',
    deletingAt: null,
    createdAt: '2026-12-04T10:00:00.000Z',
    updatedAt: '2026-12-04T10:00:00.000Z',
  };

  function setup(isActiveResult = true) {
    const repo = new InMemoryExecutionRepository();
    const queue = new InMemoryJobQueue();
    repo.setJobQueue(queue);
    const grants = new Map<string, boolean>();

    const broker: ICredentialBroker = {
      validateComputeProviderCredential: async () => {},
      resolveConfiguredCredentialId: async () => '',
      createGrant: async (execId) => {
        grants.set(execId, true);
        return { executionId: execId, bindingKeys: [] };
      },
      resolveForExecution: async () => ({}),
      revokeGrant: async (execId) => {
        grants.set(execId, false);
      },
    };

    const providerRegistry: IComputeProviderRegistry = {
      selectForExecution: async () => provider,
      findById: async () => provider,
      isActive: async () => isActiveResult,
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
        stop: async () => ({ outcome: 'stopped' }),
        release: async () => ({ outcome: 'released', releasedHandles: [] }),
      }),
    };

    const config = {
      getExecutions: () => ({
        startDeadlineSec: 600,
        observeIntervalSec: 5,
        observeTimeoutSec: 15,
        abortGraceSec: 30,
        tickerIntervalMs: 2000,
        dockerDefaultStopTimeoutSec: 15,
        actionHeartbeatSec: 15,
        gitlabClockSkewSec: 60,
      }),
    } as unknown as IConfig;

    const reconciler = new ExecutionReconciler(
      repo,
      queue,
      adapterRegistry,
      config,
    );
    const service = new ExecutionsService(
      repo,
      new DtConfigurationInterpreter(),
      providerRegistry,
      broker,
      new AccessPolicy(),
      new HttpAuthzMapper(),
      reconciler,
      { now: () => new Date('2026-12-04T12:00:00.000Z') },
    );

    return { repo, queue, grants, service };
  }

  it('commits 2-step Saga, emits initial starting event, and enforces NF3 owner isolation and FR28 active check', async () => {
    void VALID_YAML;
    const { service, grants, queue, repo } = setup(true);
    const started = await service.requestStart(alice, DOCKER_YAML);

    expect(started.status).toBe('starting');
    expect(grants.get(started.id)).toBe(true);
    expect(
      queue.events.some(
        (e) =>
          e.eventType === 'execution.status_changed' && e.status === 'starting',
      ),
    ).toBe(true);
    expect(await repo.exists(started.id)).toBe(true);
    expect(await repo.hasActiveOrUnsettledForProvider(provider.id)).toBe(true);

    // Bob gets 404 anti-enumeration on Alice's execution (NF3)
    await expect(service.getExecution(bob, started.id)).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      service.requestTermination(bob, started.id),
    ).rejects.toMatchObject({ status: 404 });

    expect(repo.getActions(started.id)[0]?.kind).toBe('provision');
  });

  it('compensates (deletes execution row and revokes grant) when provider enters FR28 deletion mid-saga', async () => {
    const { service, grants, queue, repo } = setup(false);
    await expect(
      service.requestStart(alice, DOCKER_YAML),
    ).rejects.toMatchObject({
      status: 409,
    });

    expect([...grants.values()].every((v) => v === false)).toBe(true);
    expect(queue.events).toHaveLength(0);
    expect(await repo.hasActiveOrUnsettledForProvider(provider.id)).toBe(false);
  });
});

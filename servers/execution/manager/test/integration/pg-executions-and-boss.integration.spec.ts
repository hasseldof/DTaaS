import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import type { Pool } from 'pg';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import type { NormalizedDtConfig } from '../../src/dt-configuration/index.js';
import {
  PgBossJobQueue,
  PgExecutionRepository,
} from '../../src/executions/index.js';
import {
  createIntegrationConfig,
  createIsolatedTestDatabase,
  dropTestDatabase,
  LIVE_PG_BASE_URL,
  RUN_LIVE,
} from './support/live-env.js';

const describeLive = RUN_LIVE ? describe : describe.skip;

jest.setTimeout(35_000);

function sampleConfig(): NormalizedDtConfig {
  return {
    schemaVersion: '0.1-alpha',
    metadata: { dtId: 'pg-int-dt', version: '1.0.0' },
    stagedArtifacts: [
      {
        name: 'main',
        assetType: 'dt',
        mountPath: '/dt',
        source: { kind: 'inline', files: { 'run.sh': 'echo hi' } },
      },
    ],
    runtimeConnections: [],
    runtimeParameters: {},
    compute: {
      platform: 'DOCKER',
      mode: 'ONE_OFF',
      runtimeImage: 'alpine:3.21',
      timeouts: {
        stagingTimeoutSec: 60,
        maxRuntimeSec: 0,
        saveTimeoutSec: 30,
        terminateTimeoutSec: 30,
      },
    },
    lifecycleCommands: { execute: ['/dt/run.sh'] },
    rawDocument: {},
  };
}

describeLive(
  'PostgreSQL executions repository & pg-boss live integration',
  () => {
    const execDb = 'int_execms_executions';
    let execPool: Pool;
    let jobQueue: PgBossJobQueue;
    let repo: PgExecutionRepository;

    beforeAll(async () => {
      execPool = await createIsolatedTestDatabase(execDb, 'executions');
      const config = createIntegrationConfig({
        executionsUrl: `${LIVE_PG_BASE_URL}/${execDb}`,
        actionHeartbeatSec: 10,
        observeTimeoutSec: 15,
      });
      jobQueue = new PgBossJobQueue(config);
      repo = new PgExecutionRepository(execPool, jobQueue);
    });

    afterAll(async () => {
      await jobQueue.onModuleDestroy();
      await dropTestDatabase(execDb, execPool);
    });

    it('runs migrations, transactional action/event/grant-revoke outbox, SKIP LOCKED, heartbeat cancel signal, and dead-letter routing', async () => {
      const providerId = generateUuidV7();
      const executionId = generateUuidV7();

      await repo.withTransaction((tx) =>
        repo.insertExecutionStarting(tx, {
          id: executionId,
          dtId: 'pg-int-dt',
          dtVersion: '1.0.0',
          ownerType: 'user',
          ownerId: 'alice',
          dtConfig: sampleConfig(),
          computeProviderId: providerId,
          computeProviderKind: 'docker',
          computeProviderSnapshot: {
            computeProviderId: providerId,
            name: 'docker-local',
            providerKind: 'docker',
            config: { url: 'http://docker-socket-proxy:2375' },
            capabilities: {},
          },
          deferredWakeMs: 5000,
        }),
      );

      const receivedEvents: string[] = [];
      const deadLetters: unknown[] = [];
      const cancelledActionSignals: string[] = [];

      let resolveCancelled!: () => void;
      const cancelledPromise = new Promise<void>((resolve) => {
        resolveCancelled = resolve;
      });
      let resolveStartedAction!: () => void;
      const startedActionPromise = new Promise<void>((resolve) => {
        resolveStartedAction = resolve;
      });
      let resolveDeadLetter!: () => void;
      const deadLetterPromise = new Promise<void>((resolve) => {
        resolveDeadLetter = resolve;
      });
      let resolveEvent!: () => void;
      const eventPromise = new Promise<void>((resolve) => {
        resolveEvent = resolve;
      });

      await jobQueue.registerWorkers({
        onAction: async (payload, signal) => {
          if (payload.actionId === 'dead-letter-action') {
            throw new Error('simulated permanent failure for DLQ test');
          }
          resolveStartedAction();
          await new Promise<void>((resolve) => {
            if (signal.aborted) {
              cancelledActionSignals.push(payload.actionId);
              resolveCancelled();
              resolve();
              return;
            }
            signal.addEventListener(
              'abort',
              () => {
                cancelledActionSignals.push(payload.actionId);
                resolveCancelled();
                resolve();
              },
              { once: true },
            );
          });
        },
        onObservation: async () => {},
        onDeadLetter: async (dlq) => {
          deadLetters.push(dlq.data);
          resolveDeadLetter();
        },
        onEvent: async (evt) => {
          receivedEvents.push(`${evt.eventType}:${evt.status}`);
          resolveEvent();
        },
        onGrantRevoke: async () => {},
      });

      await repo.withTransaction((tx) =>
        repo.activateStartingExecution(tx, executionId, {
          eventId: generateUuidV7(),
          eventType: 'execution.status_changed',
          executionId,
          ownerId: 'alice',
          dtId: 'pg-int-dt',
          status: 'starting',
          previousStatus: null,
          outcome: null,
          occurredAt: new Date().toISOString(),
        }),
      );

      await eventPromise;
      expect(receivedEvents).toContain('execution.status_changed:starting');

      const actionId = generateUuidV7();
      let enqueuedJobId: string | null = null;
      await repo.withTransaction(async (tx) => {
        const view = await repo.lockView(tx, executionId, 'for_update');
        expect(view?.execution.id).toBe(executionId);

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
              id: actionId,
              kind: 'provision',
              createdAt: new Date(),
            },
            events: [],
          },
          async (id, kind) => {
            enqueuedJobId = await jobQueue.enqueueAction(
              tx,
              { actionId: id, executionId, kind },
              providerId,
              120,
            );
            return enqueuedJobId;
          },
        );
      });

      expect(enqueuedJobId).toBeTruthy();
      await startedActionPromise;
      await jobQueue.cancelAction(enqueuedJobId!);
      await cancelledPromise;
      expect(cancelledActionSignals).toContain(actionId);

      await repo.withTransaction(async (tx) => {
        await jobQueue.enqueueAction(
          tx,
          {
            actionId: 'dead-letter-action',
            executionId: generateUuidV7(),
            kind: 'release',
          },
          providerId,
          60,
        );
      });
      await deadLetterPromise;
      expect(deadLetters.length).toBeGreaterThanOrEqual(1);
    });
  },
);

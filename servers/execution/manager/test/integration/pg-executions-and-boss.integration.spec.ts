import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import type { Pool } from 'pg';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import type { NormalizedDtConfig } from '../../src/dt-configuration/index.js';
import { buildStatusChangedEvent } from '../../src/executions/index.js';
import PgBossJobQueue from '../../src/executions/queue/pg-boss-job.queue.js';
import PgExecutionUnitOfWork from '../../src/executions/repositories/pg-execution.uow.js';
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
    manifest: {
      id: 'pg-int-dt',
      version: '1.0.0',
      mode: 'one_off',
      lifecycle: { execute: ['/dt/run.sh'] },
      parameters: {},
    },
    assets: [
      {
        name: 'main',
        mode: 'stage',
        targetPath: '/dt',
        source: { type: 'inline', files: { 'run.sh': 'echo hi' } },
      },
    ],
    externalServices: [],
    physicalTwins: [],
    infrastructure: {
      image: 'alpine:3.21',
      timeouts: {
        stagingSec: 60,
        saveSec: 30,
        terminateSec: 30,
      },
    },
    rawDocuments: [],
  };
}

describeLive(
  'PostgreSQL executions UoW, repositories & pg-boss live integration',
  () => {
    const execDb = 'int_execms_executions';
    let execPool: Pool;
    let jobQueue: PgBossJobQueue;
    let uow: PgExecutionUnitOfWork;

    beforeAll(async () => {
      execPool = await createIsolatedTestDatabase(execDb, 'executions');
      const config = createIntegrationConfig({
        executionsUrl: `${LIVE_PG_BASE_URL}/${execDb}`,
        actionHeartbeatSec: 10,
        observeTimeoutSec: 15,
      });
      jobQueue = new PgBossJobQueue(config);
      uow = new PgExecutionUnitOfWork(jobQueue, execPool);
    });

    afterAll(async () => {
      await jobQueue.onModuleDestroy();
      await dropTestDatabase(execDb, execPool);
    });

    it('runs migrations, transactional action/event/grant-revoke outbox, SKIP LOCKED, heartbeat cancel signal, and dead-letter routing', async () => {
      const providerId = generateUuidV7();
      const executionId = generateUuidV7();

      await uow.run(({ executions }) =>
        executions.createStarting({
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
            maxJobDurationSec: 0,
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

      await uow.run(async ({ executions, outbox }) => {
        const rec = await executions.activateStarting(executionId);
        const now = new Date();
        await outbox.enqueueEvent(
          buildStatusChangedEvent({
            eventId: generateUuidV7(now.getTime()),
            execution: rec,
            previousStatus: null,
            nextStatus: 'starting',
            occurredAt: now,
            outcome: null,
          }),
        );
      });

      await eventPromise;
      expect(receivedEvents).toContain('execution.status_changed:starting');

      const actionId = generateUuidV7();
      await uow.run(async ({ executions, outbox }) => {
        const view = await executions.loadForCommand(executionId);
        expect(view?.execution.id).toBe(executionId);

        // Concurrent non-blocking tryLoadForReconciliation skips locked row via SKIP LOCKED
        const concurrentView = await uow.run(({ executions: otherExecs }) =>
          otherExecs.tryLoadForReconciliation(executionId),
        );
        expect(concurrentView).toBeUndefined();

        await outbox.enqueueAction({
          actionId,
          executionId,
          kind: 'provision',
          computeProviderId: providerId,
          timeoutSec: 90,
        });
        await executions.applyDecision(
          view!,
          {
            abortActionIds: [],
            cancelActionIds: [],
            interruptActionIds: [],
            markAbortRequestedActionIds: [],
            abandonRelease: false,
            enqueueGrantRevoke: false,
            nextActionKind: 'provision',
            statusTransitions: [],
          },
          {
            id: actionId,
            kind: 'provision',
            createdAt: new Date(),
          },
        );
      });

      await startedActionPromise;
      await uow.run(({ outbox }) => outbox.cancelAction(actionId));
      await cancelledPromise;
      expect(cancelledActionSignals).toContain(actionId);

      await uow.run(({ outbox }) =>
        outbox.enqueueAction({
          actionId: 'dead-letter-action',
          executionId: generateUuidV7(),
          kind: 'release',
          computeProviderId: providerId,
          timeoutSec: 30,
        }),
      );
      await deadLetterPromise;
      expect(deadLetters.length).toBeGreaterThanOrEqual(1);
    });
  },
);

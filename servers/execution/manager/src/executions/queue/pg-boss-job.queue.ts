import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { PgBoss } from 'pg-boss';
import { CONFIG_SERVICE, type IConfig } from '../../config/config.interface.js';
import { asPgBossDb } from '../../database/pg-transaction.js';
import type { ExecutionDomainEvent } from '../domain/execution-events.js';
import type { ExecutionStatus } from '../domain/execution-lifecycle.js';
import {
  ExecutionActionEnqueueConflictError,
  ExecutionQueueNotConfiguredError,
} from '../executions.errors.js';
import type {
  ActionJobPayload,
  ExecutionActionRequest,
  ExecutionJobHandlers,
  ExecutionObservationRequest,
  GrantRevokeJobPayload,
  IExecutionOutbox,
  IJobQueue,
  ObserveJobPayload,
} from '../interfaces/job-queue.interface.js';
import type { IPgExecutionOutboxFactory } from '../repositories/pg-execution-outbox.interface.js';

const QUEUE_DEAD = 'execution-dead';
const QUEUE_ACTION = 'execution-action';
const QUEUE_OBSERVE = 'execution-observe';
const QUEUE_EVENT = 'execution-event';
const QUEUE_GRANT_REVOKE = 'grant-revoke';

interface QueuedEventBase {
  readonly eventId: string;
  readonly executionId: string;
  readonly ownerId: string;
  readonly dtId: string;
  readonly status: ExecutionStatus;
  readonly occurredAt: string;
}

type QueuedExecutionEvent =
  | (QueuedEventBase & {
      readonly eventType: 'execution.status_changed';
      readonly previousStatus: ExecutionStatus | null;
      readonly outcome: {
        readonly reason: string;
        readonly detail: string | null;
        readonly exitCode: number | null;
        readonly at: string;
      } | null;
    })
  | (QueuedEventBase & {
      readonly eventType: 'execution.save_updated';
      readonly save: {
        readonly actionId: string;
        readonly status: string;
        readonly exitCode: number | null;
        readonly failureReason: string | null;
        readonly startedAt: string | null;
        readonly finishedAt: string | null;
      };
    })
  | (QueuedEventBase & {
      readonly eventType: 'execution.reachability_changed';
      readonly reachability: {
        readonly isReachable: boolean;
        readonly lastObservedAt: string | null;
        readonly unreachableSince: string | null;
        readonly lastAttemptAt: string;
      };
    });

function serializeEventForQueue(
  event: ExecutionDomainEvent,
): QueuedExecutionEvent {
  const base: QueuedEventBase = {
    eventId: event.eventId,
    executionId: event.executionId,
    ownerId: event.ownerId,
    dtId: event.dtId,
    status: event.status,
    occurredAt: event.occurredAt.toISOString(),
  };

  if (event.eventType === 'execution.status_changed') {
    return {
      ...base,
      eventType: event.eventType,
      previousStatus: event.previousStatus,
      outcome: event.outcome
        ? {
            reason: event.outcome.reason,
            detail: event.outcome.detail,
            exitCode: event.outcome.exitCode,
            at: event.outcome.at.toISOString(),
          }
        : null,
    };
  }
  if (event.eventType === 'execution.save_updated') {
    return {
      ...base,
      eventType: event.eventType,
      save: {
        actionId: event.save.actionId,
        status: event.save.status,
        exitCode: event.save.exitCode,
        failureReason: event.save.failureReason,
        startedAt: event.save.startedAt
          ? event.save.startedAt.toISOString()
          : null,
        finishedAt: event.save.finishedAt
          ? event.save.finishedAt.toISOString()
          : null,
      },
    };
  }
  return {
    ...base,
    eventType: event.eventType,
    reachability: {
      isReachable: event.reachability.isReachable,
      lastObservedAt: event.reachability.lastObservedAt
        ? event.reachability.lastObservedAt.toISOString()
        : null,
      unreachableSince: event.reachability.unreachableSince
        ? event.reachability.unreachableSince.toISOString()
        : null,
      lastAttemptAt: event.reachability.lastAttemptAt.toISOString(),
    },
  };
}

function hydrateEventFromQueue(
  raw: QueuedExecutionEvent,
): ExecutionDomainEvent {
  const base = {
    eventId: raw.eventId,
    executionId: raw.executionId,
    ownerId: raw.ownerId,
    dtId: raw.dtId,
    status: raw.status,
    occurredAt: new Date(raw.occurredAt),
  };

  if (raw.eventType === 'execution.status_changed') {
    return {
      ...base,
      eventType: raw.eventType,
      previousStatus: raw.previousStatus,
      outcome: raw.outcome
        ? {
            reason: raw.outcome.reason,
            detail: raw.outcome.detail,
            exitCode: raw.outcome.exitCode,
            at: new Date(raw.outcome.at),
          }
        : null,
    };
  }
  if (raw.eventType === 'execution.save_updated') {
    return {
      ...base,
      eventType: raw.eventType,
      save: {
        actionId: raw.save.actionId,
        status: raw.save.status,
        exitCode: raw.save.exitCode,
        failureReason: raw.save.failureReason,
        startedAt: raw.save.startedAt ? new Date(raw.save.startedAt) : null,
        finishedAt: raw.save.finishedAt ? new Date(raw.save.finishedAt) : null,
      },
    };
  }
  return {
    ...base,
    eventType: raw.eventType,
    reachability: {
      isReachable: raw.reachability.isReachable,
      lastObservedAt: raw.reachability.lastObservedAt
        ? new Date(raw.reachability.lastObservedAt)
        : null,
      unreachableSince: raw.reachability.unreachableSince
        ? new Date(raw.reachability.unreachableSince)
        : null,
      lastAttemptAt: new Date(raw.reachability.lastAttemptAt),
    },
  };
}

@Injectable()
export default class PgBossJobQueue
  implements IJobQueue, IPgExecutionOutboxFactory, OnModuleDestroy
{
  private readonly logger = new Logger(PgBossJobQueue.name);
  private boss?: PgBoss;
  private startPromise?: Promise<PgBoss | undefined>;

  constructor(@Inject(CONFIG_SERVICE) private readonly config: IConfig) {}

  createScopedOutbox(client: PoolClient): IExecutionOutbox {
    const db = asPgBossDb(client);
    return {
      enqueueAction: async (request: ExecutionActionRequest) => {
        const boss = await this.requireBoss();
        const payload: ActionJobPayload = {
          actionId: request.actionId,
          executionId: request.executionId,
          kind: request.kind,
        };
        const jobId = await boss.send(QUEUE_ACTION, payload, {
          id: request.actionId,
          db,
          singletonKey: request.executionId,
          group: { id: request.computeProviderId, tier: request.kind },
          expireInSeconds: Math.max(30, request.timeoutSec + 30),
          heartbeatSeconds: this.config.getExecutions().actionHeartbeatSec,
          retryLimit: 0,
          deadLetter: QUEUE_DEAD,
        });
        if (jobId === null) {
          throw new ExecutionActionEnqueueConflictError(
            request.executionId,
            request.actionId,
          );
        }
      },
      enqueueObservation: async (request: ExecutionObservationRequest) => {
        const boss = await this.requireBoss();
        await boss.send(
          QUEUE_OBSERVE,
          { executionId: request.executionId },
          {
            db,
            singletonKey: request.executionId,
            group: { id: request.computeProviderId, tier: 'observe' },
            expireInSeconds: Math.max(
              30,
              this.config.getExecutions().observeTimeoutSec + 15,
            ),
            retryLimit: 0,
            deadLetter: QUEUE_DEAD,
          },
        );
      },
      cancelAction: async (actionId: string) => {
        const boss = await this.requireBoss();
        await boss.cancel(QUEUE_ACTION, actionId, { db });
      },
      enqueueEvent: async (event: ExecutionDomainEvent) => {
        const boss = await this.requireBoss();
        await boss.send(QUEUE_EVENT, serializeEventForQueue(event), { db });
      },
      enqueueGrantRevoke: async (executionId: string) => {
        const boss = await this.requireBoss();
        await boss.send(
          QUEUE_GRANT_REVOKE,
          { executionId },
          { db, singletonKey: executionId },
        );
      },
    };
  }

  async registerWorkers(handlers: ExecutionJobHandlers): Promise<void> {
    const boss = await this.ensureStarted();
    if (!boss) return;

    await boss.work<ActionJobPayload>(
      QUEUE_ACTION,
      { localConcurrency: 4, groupConcurrency: 8 },
      async (jobs) => {
        await Promise.all(
          jobs.map((job) => handlers.onAction(job.data, job.signal)),
        );
      },
    );

    await boss.work<ObserveJobPayload>(
      QUEUE_OBSERVE,
      { localConcurrency: 4, groupConcurrency: 8 },
      async (jobs) => {
        await Promise.all(
          jobs.map((job) => handlers.onObservation(job.data, job.signal)),
        );
      },
    );

    await boss.work<unknown>(QUEUE_DEAD, async (jobs) => {
      for (const job of jobs) {
        await handlers.onDeadLetter({
          sourceQueue: QUEUE_DEAD,
          data: job.data,
        });
      }
    });

    await boss.work<QueuedExecutionEvent>(
      QUEUE_EVENT,
      { batchSize: 50, pollingIntervalSeconds: 0.5, burstWhenBatchFull: true },
      async (jobs) => {
        for (const job of jobs) {
          await handlers.onEvent(hydrateEventFromQueue(job.data));
        }
      },
    );

    await boss.work<GrantRevokeJobPayload>(
      QUEUE_GRANT_REVOKE,
      { batchSize: 20, pollingIntervalSeconds: 0.5, burstWhenBatchFull: true },
      async (jobs) => {
        for (const job of jobs) {
          await handlers.onGrantRevoke(job.data);
        }
      },
    );
  }

  async onModuleDestroy(): Promise<void> {
    if (this.boss) {
      await this.boss.stop({ graceful: true, timeout: 3000 });
      this.boss = undefined;
      this.startPromise = undefined;
    }
  }

  private async requireBoss(): Promise<PgBoss> {
    const boss = await this.ensureStarted();
    if (!boss) {
      throw new ExecutionQueueNotConfiguredError();
    }
    return boss;
  }

  private async ensureStarted(): Promise<PgBoss | undefined> {
    if (this.boss) return this.boss;
    const url = this.config.getDatabase().executionsUrl;
    if (!url) return undefined;

    if (!this.startPromise) {
      this.startPromise = this.initBoss(url);
    }
    return this.startPromise;
  }

  private async initBoss(connectionString: string): Promise<PgBoss> {
    const boss = new PgBoss({ connectionString, max: 6 });
    boss.on('error', (error) => {
      this.logger.error(`pg-boss executions error: ${error.message}`);
    });
    await boss.start();

    const heartbeatSeconds = this.config.getExecutions().actionHeartbeatSec;
    await boss.createQueue(QUEUE_DEAD, { retryLimit: 3, retryDelay: 5 });
    await boss.createQueue(QUEUE_ACTION, {
      policy: 'singleton',
      deadLetter: QUEUE_DEAD,
      retryLimit: 0,
      heartbeatSeconds,
    });
    await boss.createQueue(QUEUE_OBSERVE, {
      policy: 'stately',
      deadLetter: QUEUE_DEAD,
      retryLimit: 0,
    });
    const eventMaxAgeSec = this.config.getMqtt().eventMaxAgeSec;
    const eventRetryLimit = Math.max(10, Math.ceil(eventMaxAgeSec / 60));
    await boss.createQueue(QUEUE_EVENT, {
      retryLimit: eventRetryLimit,
      retryDelay: 2,
      retryBackoff: true,
      retryDelayMax: 60,
    });
    await boss.createQueue(QUEUE_GRANT_REVOKE, {
      retryLimit: 10,
      retryDelay: 2,
      retryBackoff: true,
      retryDelayMax: 60,
    });

    this.boss = boss;
    return boss;
  }
}

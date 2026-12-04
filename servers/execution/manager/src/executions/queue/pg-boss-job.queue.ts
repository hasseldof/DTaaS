import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import { PgBoss } from 'pg-boss';
import { CONFIG_SERVICE, type IConfig } from '../../config/config.interface.js';
import type { ExecutionDomainEvent } from '../../mqtt/interfaces/execution-event-publisher.interface.js';
import type { IExecutionTx } from '../interfaces/execution-repository.interface.js';
import type {
  ActionJobPayload,
  ExecutionJobHandlers,
  GrantRevokeJobPayload,
  IJobQueue,
  ObserveJobPayload,
} from '../interfaces/job-queue.interface.js';

const QUEUE_DEAD = 'execution-dead';
const QUEUE_ACTION = 'execution-action';
const QUEUE_OBSERVE = 'execution-observe';
const QUEUE_EVENT = 'execution-event';
const QUEUE_GRANT_REVOKE = 'grant-revoke';

@Injectable()
export default class PgBossJobQueue implements IJobQueue, OnModuleDestroy {
  private readonly logger = new Logger(PgBossJobQueue.name);
  private boss?: PgBoss;
  private startPromise?: Promise<PgBoss | undefined>;

  constructor(@Inject(CONFIG_SERVICE) private readonly config: IConfig) {}

  async enqueueAction(
    tx: IExecutionTx,
    payload: ActionJobPayload,
    providerId: string,
    expireInSec = 900,
  ): Promise<string | null> {
    const boss = await this.ensureStarted();
    if (!boss) return null;
    return boss.send(QUEUE_ACTION, payload, {
      db: tx,
      singletonKey: payload.executionId,
      group: { id: providerId, tier: payload.kind },
      expireInSeconds: Math.max(30, expireInSec),
      heartbeatSeconds: this.config.getExecutions().actionHeartbeatSec,
      retryLimit: 0,
      deadLetter: QUEUE_DEAD,
    });
  }

  async enqueueObservation(
    tx: IExecutionTx | null,
    executionId: string,
    providerId: string,
  ): Promise<string | null> {
    const boss = await this.ensureStarted();
    if (!boss) return null;
    return boss.send(
      QUEUE_OBSERVE,
      { executionId },
      {
        ...(tx ? { db: tx } : {}),
        singletonKey: executionId,
        group: { id: providerId, tier: 'observe' },
        expireInSeconds: Math.max(
          30,
          this.config.getExecutions().observeTimeoutSec + 15,
        ),
        retryLimit: 0,
        deadLetter: QUEUE_DEAD,
      },
    );
  }

  async enqueueEvent(
    tx: IExecutionTx,
    event: ExecutionDomainEvent,
  ): Promise<string | null> {
    const boss = await this.ensureStarted();
    if (!boss) return null;
    return boss.send(QUEUE_EVENT, event, { db: tx });
  }

  async enqueueGrantRevoke(
    tx: IExecutionTx,
    executionId: string,
  ): Promise<string | null> {
    const boss = await this.ensureStarted();
    if (!boss) return null;
    return boss.send(
      QUEUE_GRANT_REVOKE,
      { executionId },
      { db: tx, singletonKey: executionId },
    );
  }

  async cancelAction(jobId: string): Promise<void> {
    const boss = await this.ensureStarted();
    if (!boss) return;
    await boss.cancel(QUEUE_ACTION, jobId);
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

    await boss.work<ExecutionDomainEvent>(QUEUE_EVENT, async (jobs) => {
      for (const job of jobs) {
        await handlers.onEvent(job.data);
      }
    });

    await boss.work<GrantRevokeJobPayload>(QUEUE_GRANT_REVOKE, async (jobs) => {
      for (const job of jobs) {
        await handlers.onGrantRevoke(job.data);
      }
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.boss) {
      await this.boss.stop({ graceful: true, timeout: 3000 });
      this.boss = undefined;
      this.startPromise = undefined;
    }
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

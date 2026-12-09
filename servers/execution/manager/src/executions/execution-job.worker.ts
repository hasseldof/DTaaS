import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import {
  EXECUTION_GRANT_SERVICE,
  type IExecutionGrantService,
} from '../credentials/index.js';
import {
  EXECUTION_EVENT_PUBLISHER,
  type IExecutionEventPublisher,
} from '../mqtt/index.js';
import type { ExecutionDomainEvent } from './domain/execution-events.js';
import ExecutionReconciliationService from './execution-reconciliation.service.js';
import { EXECUTION_JOB_QUEUE } from './executions.tokens.js';
import type {
  ActionJobPayload,
  DeadLetterPayload,
  GrantRevokeJobPayload,
  IJobQueue,
  ObserveJobPayload,
} from './interfaces/job-queue.interface.js';
import ActionExecutionService from './tasks/action-execution.service.js';
import ExecutionObservationService from './tasks/execution-observation.service.js';

@Injectable()
export default class ExecutionJobWorker implements OnApplicationBootstrap {
  constructor(
    @Inject(EXECUTION_JOB_QUEUE) private readonly jobQueue: IJobQueue,
    private readonly actionExecutionService: ActionExecutionService,
    private readonly observationService: ExecutionObservationService,
    private readonly reconciliationService: ExecutionReconciliationService,
    @Inject(EXECUTION_EVENT_PUBLISHER)
    private readonly eventPublisher: IExecutionEventPublisher,
    @Inject(EXECUTION_GRANT_SERVICE)
    private readonly executionGrantService: IExecutionGrantService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.jobQueue.registerWorkers({
      onAction: (payload, signal) => this.handleAction(payload, signal),
      onObservation: (payload, signal) =>
        this.handleObservation(payload, signal),
      onDeadLetter: (payload) => this.handleDeadLetter(payload),
      onEvent: (event) => this.handleEvent(event),
      onGrantRevoke: (payload) => this.handleGrantRevoke(payload),
    });
  }

  async handleAction(
    payload: ActionJobPayload,
    jobSignal: AbortSignal,
  ): Promise<void> {
    try {
      await this.actionExecutionService.execute(payload, jobSignal);
    } finally {
      await this.reconciliationService.wake(payload.executionId);
    }
  }

  async handleObservation(
    payload: ObserveJobPayload,
    jobSignal: AbortSignal,
  ): Promise<void> {
    try {
      await this.observationService.observe(payload.executionId, jobSignal);
    } finally {
      await this.reconciliationService.wake(payload.executionId);
    }
  }

  async handleDeadLetter(payload: DeadLetterPayload): Promise<void> {
    const data = payload.data as { actionId?: unknown; executionId?: unknown };
    if (typeof data?.actionId === 'string') {
      await this.actionExecutionService.interruptAction(data.actionId);
    }
    if (typeof data?.executionId === 'string') {
      await this.reconciliationService.wake(data.executionId);
    }
  }

  async handleEvent(event: ExecutionDomainEvent): Promise<void> {
    await this.eventPublisher.publish(event);
  }

  async handleGrantRevoke(payload: GrantRevokeJobPayload): Promise<void> {
    await this.executionGrantService.revokeGrant(payload.executionId);
  }
}

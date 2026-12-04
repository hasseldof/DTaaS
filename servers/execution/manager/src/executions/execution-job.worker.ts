import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import {
  CREDENTIAL_BROKER,
  type ICredentialBroker,
} from '../credentials/index.js';
import {
  EXECUTION_EVENT_PUBLISHER,
  type ExecutionDomainEvent,
  type IExecutionEventPublisher,
} from '../mqtt/index.js';
import ExecutionReconciler from './execution.reconciler.js';
import {
  EXECUTION_FACT_RECORDER,
  EXECUTION_JOB_QUEUE,
} from './executions.tokens.js';
import type { IExecutionFactRecorder } from './interfaces/execution-repository.interface.js';
import type {
  ActionJobPayload,
  DeadLetterPayload,
  GrantRevokeJobPayload,
  IJobQueue,
  ObserveJobPayload,
} from './interfaces/job-queue.interface.js';
import ActionRunner from './tasks/action.runner.js';
import ObservationRunner from './tasks/observation.runner.js';

@Injectable()
export default class ExecutionJobWorker implements OnApplicationBootstrap {
  constructor(
    @Inject(EXECUTION_JOB_QUEUE) private readonly jobQueue: IJobQueue,
    @Inject(EXECUTION_FACT_RECORDER)
    private readonly factRecorder: IExecutionFactRecorder,
    private readonly actionRunner: ActionRunner,
    private readonly observationRunner: ObservationRunner,
    private readonly reconciler: ExecutionReconciler,
    @Inject(EXECUTION_EVENT_PUBLISHER)
    private readonly eventPublisher: IExecutionEventPublisher,
    @Inject(CREDENTIAL_BROKER)
    private readonly credentialBroker: ICredentialBroker,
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
      await this.actionRunner.run(payload, jobSignal);
    } finally {
      await this.reconciler.wake(payload.executionId);
    }
  }

  async handleObservation(
    payload: ObserveJobPayload,
    jobSignal: AbortSignal,
  ): Promise<void> {
    try {
      await this.observationRunner.run(payload.executionId, jobSignal);
    } finally {
      await this.reconciler.wake(payload.executionId);
    }
  }

  async handleDeadLetter(payload: DeadLetterPayload): Promise<void> {
    const data = payload.data as { actionId?: unknown; executionId?: unknown };
    if (typeof data?.actionId === 'string') {
      await this.factRecorder.interruptAction(
        data.actionId,
        typeof data.executionId === 'string' ? data.executionId : undefined,
      );
    }
    if (typeof data?.executionId === 'string') {
      await this.reconciler.wake(data.executionId);
    }
  }

  async handleEvent(event: ExecutionDomainEvent): Promise<void> {
    await this.eventPublisher.publish(event);
  }

  async handleGrantRevoke(payload: GrantRevokeJobPayload): Promise<void> {
    await this.credentialBroker.revokeGrant(payload.executionId);
  }
}

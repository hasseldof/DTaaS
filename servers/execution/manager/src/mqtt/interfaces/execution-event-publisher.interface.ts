import type { ExecutionDomainEvent } from '../../executions/domain/execution-events.js';
import type { ExecutionStatus } from '../../executions/domain/execution-lifecycle.js';

export type {
  ExecutionDomainEvent,
  ExecutionOutcomeEventPayload,
  ReachabilitySnapshotEventPayload,
  SaveActionSummaryEventPayload,
} from '../../executions/domain/execution-events.js';

export interface SerializedExecutionOutcome {
  readonly reason: string;
  readonly detail: string | null;
  readonly exitCode: number | null;
  readonly at: string;
}

export interface SerializedSaveActionSummary {
  readonly actionId: string;
  readonly status: string;
  readonly exitCode: number | null;
  readonly failureReason: string | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

export interface SerializedReachabilitySnapshot {
  readonly isReachable: boolean;
  readonly lastObservedAt: string | null;
  readonly unreachableSince: string | null;
  readonly lastAttemptAt: string;
}

interface SerializedExecutionEventBase {
  readonly schemaVersion: '1';
  readonly eventId: string;
  readonly executionId: string;
  readonly dtId: string;
  readonly status: ExecutionStatus;
  readonly occurredAt: string;
}

export type SerializedExecutionEvent =
  | (SerializedExecutionEventBase & {
      readonly eventType: 'execution.status_changed';
      readonly previousStatus: ExecutionStatus | null;
      readonly outcome: SerializedExecutionOutcome | null;
    })
  | (SerializedExecutionEventBase & {
      readonly eventType: 'execution.save_updated';
      readonly save: SerializedSaveActionSummary;
    })
  | (SerializedExecutionEventBase & {
      readonly eventType: 'execution.reachability_changed';
      readonly reachability: SerializedReachabilitySnapshot;
    });

export interface IExecutionEventPublisher {
  publish(event: ExecutionDomainEvent): Promise<void>;
}

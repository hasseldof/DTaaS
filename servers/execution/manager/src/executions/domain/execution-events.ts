import type { ExecutionStatus } from './execution-lifecycle.js';

export interface ExecutionOutcomeEventPayload {
  readonly reason: string;
  readonly detail: string | null;
  readonly exitCode: number | null;
  readonly at: Date;
}

export interface SaveActionSummaryEventPayload {
  readonly actionId: string;
  readonly status: string;
  readonly exitCode: number | null;
  readonly failureReason: string | null;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
}

export interface ReachabilitySnapshotEventPayload {
  readonly isReachable: boolean;
  readonly lastObservedAt: Date | null;
  readonly unreachableSince: Date | null;
  readonly lastAttemptAt: Date;
}

interface ExecutionEventBase {
  readonly eventId: string;
  readonly executionId: string;
  readonly ownerId: string;
  readonly dtId: string;
  readonly status: ExecutionStatus;
  readonly occurredAt: Date;
}

export type ExecutionDomainEvent =
  | (ExecutionEventBase & {
      readonly eventType: 'execution.status_changed';
      readonly previousStatus: ExecutionStatus | null;
      readonly outcome: ExecutionOutcomeEventPayload | null;
    })
  | (ExecutionEventBase & {
      readonly eventType: 'execution.save_updated';
      readonly save: SaveActionSummaryEventPayload;
    })
  | (ExecutionEventBase & {
      readonly eventType: 'execution.reachability_changed';
      readonly reachability: ReachabilitySnapshotEventPayload;
    });

export interface ExecutionEventSubject {
  readonly id: string;
  readonly ownerId: string;
  readonly dtId: string;
}

export interface ExecutionOutcomeEventInput {
  readonly reason: string;
  readonly detail: string | null;
  readonly exitCode: number | null;
  readonly at: Date;
}

export interface SaveActionEventInput {
  readonly id: string;
  readonly status: string;
  readonly exitCode: number | null;
  readonly failureReason: string | null;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
}

export interface ReachabilityEventInput {
  readonly isReachable: boolean;
  readonly lastObservedAt: Date | null;
  readonly unreachableSince: Date | null;
  readonly lastAttemptAt: Date | null;
}

export function buildStatusChangedEvent(params: {
  readonly eventId: string;
  readonly execution: ExecutionEventSubject;
  readonly previousStatus: ExecutionStatus | null;
  readonly nextStatus: ExecutionStatus;
  readonly occurredAt: Date;
  readonly outcome: ExecutionOutcomeEventInput | null;
}): ExecutionDomainEvent {
  return {
    eventId: params.eventId,
    eventType: 'execution.status_changed',
    executionId: params.execution.id,
    ownerId: params.execution.ownerId,
    dtId: params.execution.dtId,
    status: params.nextStatus,
    previousStatus: params.previousStatus,
    outcome: params.outcome
      ? {
          reason: String(params.outcome.reason),
          detail: params.outcome.detail,
          exitCode: params.outcome.exitCode,
          at: params.outcome.at,
        }
      : null,
    occurredAt: params.occurredAt,
  };
}

export function buildSaveUpdatedEvent(params: {
  readonly eventId: string;
  readonly execution: ExecutionEventSubject;
  readonly effectiveStatus: ExecutionStatus;
  readonly action: SaveActionEventInput;
  readonly occurredAt: Date;
}): ExecutionDomainEvent {
  const { action, occurredAt } = params;
  const isFinished = action.status !== 'pending' && action.status !== 'running';

  return {
    eventId: params.eventId,
    eventType: 'execution.save_updated',
    executionId: params.execution.id,
    ownerId: params.execution.ownerId,
    dtId: params.execution.dtId,
    status: params.effectiveStatus,
    save: {
      actionId: action.id,
      status: action.status,
      exitCode: action.exitCode,
      failureReason: action.failureReason,
      startedAt:
        action.startedAt ?? (action.status === 'running' ? occurredAt : null),
      finishedAt: isFinished ? (action.finishedAt ?? occurredAt) : null,
    },
    occurredAt,
  };
}

export function buildSaveUpdatedEventIfApplicable(params: {
  readonly eventId: string;
  readonly execution: ExecutionEventSubject;
  readonly effectiveStatus: ExecutionStatus;
  readonly action: SaveActionEventInput & { readonly kind: string };
  readonly occurredAt: Date;
}): ExecutionDomainEvent | null {
  if (params.action.kind !== 'save') {
    return null;
  }
  return buildSaveUpdatedEvent(params);
}

export function buildReachabilityChangedEvent(params: {
  readonly eventId: string;
  readonly execution: ExecutionEventSubject & {
    readonly status: ExecutionStatus;
  };
  readonly observation: ReachabilityEventInput;
  readonly occurredAt: Date;
}): ExecutionDomainEvent {
  const { execution, observation, occurredAt } = params;
  return {
    eventId: params.eventId,
    eventType: 'execution.reachability_changed',
    executionId: execution.id,
    ownerId: execution.ownerId,
    dtId: execution.dtId,
    status: execution.status,
    reachability: {
      isReachable: observation.isReachable,
      lastObservedAt: observation.lastObservedAt,
      unreachableSince: observation.unreachableSince,
      lastAttemptAt: observation.lastAttemptAt ?? occurredAt,
    },
    occurredAt,
  };
}

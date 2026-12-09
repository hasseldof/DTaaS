import type { ExecutionDomainEvent } from '../domain/execution-events.js';
import type { ExecutionActionKind } from '../executions.types.js';

export interface ActionJobPayload {
  readonly actionId: string;
  readonly executionId: string;
  readonly kind: ExecutionActionKind;
}

export interface ObserveJobPayload {
  readonly executionId: string;
}

export interface GrantRevokeJobPayload {
  readonly executionId: string;
}

export interface DeadLetterPayload {
  readonly sourceQueue: string;
  readonly data: unknown;
}

export interface ExecutionJobHandlers {
  readonly onAction: (
    payload: ActionJobPayload,
    signal: AbortSignal,
  ) => Promise<void>;
  readonly onObservation: (
    payload: ObserveJobPayload,
    signal: AbortSignal,
  ) => Promise<void>;
  readonly onDeadLetter: (payload: DeadLetterPayload) => Promise<void>;
  readonly onEvent: (event: ExecutionDomainEvent) => Promise<void>;
  readonly onGrantRevoke: (payload: GrantRevokeJobPayload) => Promise<void>;
}

export interface ExecutionActionRequest {
  readonly actionId: string;
  readonly executionId: string;
  readonly kind: ExecutionActionKind;
  readonly computeProviderId: string;
  readonly timeoutSec: number;
}

export interface ExecutionObservationRequest {
  readonly executionId: string;
  readonly computeProviderId: string;
}

export interface IExecutionOutbox {
  enqueueAction(request: ExecutionActionRequest): Promise<void>;
  enqueueObservation(request: ExecutionObservationRequest): Promise<void>;
  cancelAction(actionId: string): Promise<void>;
  enqueueEvent(event: ExecutionDomainEvent): Promise<void>;
  enqueueGrantRevoke(executionId: string): Promise<void>;
}

export interface IJobQueue {
  registerWorkers(handlers: ExecutionJobHandlers): Promise<void>;
}

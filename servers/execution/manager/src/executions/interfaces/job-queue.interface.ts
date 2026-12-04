import type { ExecutionDomainEvent } from '../../mqtt/index.js';
import type { ExecutionActionKind } from '../executions.types.js';
import type { IExecutionTx } from './execution-repository.interface.js';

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

export interface IJobQueue {
  enqueueAction(
    tx: IExecutionTx,
    payload: ActionJobPayload,
    providerId: string,
    expireInSec?: number,
  ): Promise<string | null>;
  enqueueObservation(
    tx: IExecutionTx | null,
    executionId: string,
    providerId: string,
  ): Promise<string | null>;
  enqueueEvent(
    tx: IExecutionTx,
    event: ExecutionDomainEvent,
  ): Promise<string | null>;
  enqueueGrantRevoke(
    tx: IExecutionTx,
    executionId: string,
  ): Promise<string | null>;
  cancelAction(jobId: string): Promise<void>;
  registerWorkers(handlers: ExecutionJobHandlers): Promise<void>;
}

import type { ProviderKind } from '../../provider-registry/provider-registry.types.js';
import {
  deriveReleaseState,
  type ExecutionStatus,
  type ReleaseState,
} from '../domain/execution-lifecycle.js';
import type {
  ExecutionActionKind,
  ExecutionActionRecord,
  ExecutionActionStatus,
  ExecutionObservationRecord,
  ExecutionOutputEntry,
  ExecutionRecord,
  ExecutionResourceRecord,
} from '../executions.types.js';

export interface ExecutionSummaryDto {
  readonly id: string;
  readonly dtId: string;
  readonly dtVersion: string | null;
  readonly status: ExecutionStatus;
  readonly computeProviderId: string;
  readonly computeProviderKind: ProviderKind;
  readonly releaseState: ReleaseState;
  readonly reachability: {
    readonly isReachable: boolean;
    readonly lastObservedAt: string | null;
    readonly unreachableSince: string | null;
    readonly lastAttemptAt: string | null;
  };
  readonly outcome: {
    readonly reason: string;
    readonly detail: string | null;
    readonly exitCode: number | null;
    readonly at: string;
  } | null;
  readonly createdAt: string;
  readonly startedRunningAt: string | null;
  readonly updatedAt: string;
}

export interface ExecutionActionDto {
  readonly id: string;
  readonly kind: ExecutionActionKind;
  readonly status: ExecutionActionStatus;
  readonly exitCode: number | null;
  readonly failureReason: string | null;
  readonly failureDetail: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

export interface ExecutionDetailsDto extends ExecutionSummaryDto {
  readonly actions: readonly ExecutionActionDto[];
  readonly output: readonly ExecutionOutputEntry[];
  readonly nextOutputAfterId: number | null;
}

export function toExecutionSummaryDto(
  execution: ExecutionRecord,
  resources: readonly ExecutionResourceRecord[],
  actionRuns: readonly ExecutionActionRecord[],
  observation: ExecutionObservationRecord,
): ExecutionSummaryDto {
  return {
    id: execution.id,
    dtId: execution.dtId,
    dtVersion: execution.dtVersion,
    status: execution.status,
    computeProviderId: execution.computeProviderId,
    computeProviderKind: execution.computeProviderKind,
    releaseState: deriveReleaseState(execution, resources, actionRuns),
    reachability: {
      isReachable: observation.isReachable,
      lastObservedAt: observation.lastObservedAt
        ? observation.lastObservedAt.toISOString()
        : null,
      unreachableSince: observation.unreachableSince
        ? observation.unreachableSince.toISOString()
        : null,
      lastAttemptAt: observation.lastAttemptAt
        ? observation.lastAttemptAt.toISOString()
        : null,
    },
    outcome: execution.outcomeReason
      ? {
          reason: execution.outcomeReason,
          detail: execution.outcomeDetail,
          exitCode: execution.exitCode,
          at: (execution.outcomeAt ?? execution.updatedAt).toISOString(),
        }
      : null,
    createdAt: execution.createdAt.toISOString(),
    startedRunningAt: execution.startedRunningAt
      ? execution.startedRunningAt.toISOString()
      : null,
    updatedAt: execution.updatedAt.toISOString(),
  };
}

export function toExecutionDetailsDto(
  execution: ExecutionRecord,
  resources: readonly ExecutionResourceRecord[],
  actionRuns: readonly ExecutionActionRecord[],
  observation: ExecutionObservationRecord,
  output: readonly ExecutionOutputEntry[],
): ExecutionDetailsDto {
  return {
    ...toExecutionSummaryDto(execution, resources, actionRuns, observation),
    actions: actionRuns.map((action) => ({
      id: action.id,
      kind: action.kind,
      status: action.status,
      exitCode: action.exitCode,
      failureReason: action.failureReason,
      failureDetail: action.failureDetail,
      createdAt: action.createdAt.toISOString(),
      startedAt: action.startedAt ? action.startedAt.toISOString() : null,
      finishedAt: action.finishedAt ? action.finishedAt.toISOString() : null,
    })),
    output,
    nextOutputAfterId: output.length > 0 ? output[output.length - 1].id : null,
  };
}

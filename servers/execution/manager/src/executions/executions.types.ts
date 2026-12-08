import type { OwnerType } from '../auth/auth.types.js';
import type { AppErrorCode } from '../common/errors/app.error.js';
import type { NormalizedDtConfig } from '../dt-configuration/model.js';
import type { ExecutionDomainEvent } from '../mqtt/interfaces/execution-event-publisher.interface.js';
import type { ResourceKind } from '../provider-adapters/provider-adapters.types.js';
import type {
  ComputeProviderSnapshot,
  ProviderKind,
} from '../provider-registry/provider-registry.types.js';

export type ExecutionStatus =
  | 'starting'
  | 'running'
  | 'terminating'
  | 'completed'
  | 'failed'
  | 'terminated';

export type ExecutionActionKind =
  'provision' | 'save' | 'terminate' | 'stop' | 'release';

export type ExecutionActionStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'unreachable'
  | 'aborted'
  | 'timed_out'
  | 'interrupted';

export type ReleaseState = 'not_needed' | 'pending' | 'released' | 'abandoned';

export type ObservedStatus = 'pending' | 'running' | 'ended' | 'gone';

export type OutcomeReason =
  | 'exited'
  | 'terminated_on_request'
  | 'start_failed'
  | 'start_timed_out'
  | 'credential_unavailable'
  | 'exited_nonzero'
  | 'out_of_memory'
  | 'platform_time_limit'
  | 'cancelled_externally'
  | 'environment_gone'
  | 'continuous_ended'
  | 'compute_provider_credential_unavailable'
  | 'release_abandoned'
  | 'platform_error';

export interface ExecutionRecord {
  readonly id: string;
  readonly dtId: string;
  readonly dtVersion: string | null;
  readonly ownerType: OwnerType;
  readonly ownerId: string;
  readonly dtConfig: NormalizedDtConfig;
  readonly computeProviderId: string;
  readonly computeProviderKind: ProviderKind;
  readonly computeProviderSnapshot: ComputeProviderSnapshot;
  readonly status: ExecutionStatus;
  readonly startedRunningAt: Date | null;
  readonly outcomeReason: string | null;
  readonly outcomeDetail: string | null;
  readonly exitCode: number | null;
  readonly outcomeAt: Date | null;
  readonly terminateRequestedAt: Date | null;
  readonly stopReason: string | null;
  readonly stopDetail: string | null;
  readonly releaseAbandonedAt: Date | null;
  readonly grantRevokeEnqueuedAt: Date | null;
  readonly nextPassAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ExecutionActionRecord {
  readonly id: string;
  readonly executionId: string;
  readonly kind: ExecutionActionKind;
  readonly jobId: string | null;
  readonly status: ExecutionActionStatus;
  readonly resultPhase: 'pending' | 'running' | null;
  readonly platformHandle: string | null;
  readonly attemptedMutation: boolean;
  readonly exitCode: number | null;
  readonly failureReason: string | null;
  readonly failureDetail: string | null;
  readonly createdAt: Date;
  readonly abortRequestedAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
}

export interface ExecutionResourceRecord {
  readonly id: string;
  readonly executionId: string;
  readonly executionActionId: string;
  readonly resourceKind: ResourceKind;
  readonly platformHandle: string;
  readonly allocatedAt: Date;
  readonly releaseRequestedAt: Date | null;
  readonly releasedAt: Date | null;
  readonly abandonedAt: Date | null;
}

export interface ExecutionObservationRecord {
  readonly executionId: string;
  readonly observeAt: Date | null;
  readonly lastAttemptAt: Date | null;
  readonly isReachable: boolean;
  readonly unreachableSince: Date | null;
  readonly failureReason: string | null;
  readonly lastObservedAt: Date | null;
  readonly observedStatus: ObservedStatus | null;
  readonly executeStartedAt: Date | null;
  readonly exitCode: number | null;
  readonly endReason: string | null;
  readonly platformDetail: string | null;
  readonly activeLifecycleScriptHandles: readonly string[];
  readonly logCursor: string | null;
}

export interface ExecutionOutputEntry {
  readonly id: number;
  readonly executionId: string;
  readonly executionActionId: string | null;
  readonly source: string;
  readonly content: string;
  readonly observedAt: string;
}

export interface ExecutionView {
  readonly now: Date;
  readonly execution: ExecutionRecord;
  readonly resources: readonly ExecutionResourceRecord[];
  readonly actionRuns: readonly ExecutionActionRecord[];
  readonly observation: ExecutionObservationRecord;
}

export type ExecutionCommand =
  { readonly kind: 'save' } | { readonly kind: 'terminate' };

export type CommandReply =
  | { readonly accepted: true; readonly status: ExecutionStatus }
  | { readonly accepted: true; readonly actionId: string }
  | {
      readonly accepted: false;
      readonly errorCode: AppErrorCode;
      readonly message: string;
    };

export interface ExecutionOutcomeUpdate {
  readonly reason: OutcomeReason | string;
  readonly detail: string | null;
  readonly exitCode: number | null;
  readonly at: Date;
}

export interface NewActionSpec {
  readonly id: string;
  readonly kind: ExecutionActionKind;
  readonly createdAt: Date;
}

export interface Decision {
  readonly status?: ExecutionStatus;
  readonly startedRunningAt?: Date;
  readonly terminateRequestedAt?: Date;
  readonly stopCause?: {
    readonly reason: string;
    readonly detail: string | null;
  };
  readonly outcome?: ExecutionOutcomeUpdate;
  readonly newAction?: NewActionSpec;
  readonly abortActionIds: readonly string[];
  readonly cancelJobIds: readonly string[];
  readonly interruptActionIds: readonly string[];
  readonly markAbortRequestedActionIds: readonly string[];
  readonly abandonRelease: boolean;
  readonly enqueueGrantRevoke: boolean;
  readonly observeAt?: Date | null;
  readonly nextPassAt?: Date | null;
  readonly events: readonly ExecutionDomainEvent[];
  readonly reply?: CommandReply;
}

export interface ExecutionPolicyConfig {
  readonly startDeadlineSec: number;
  readonly observeIntervalSec: number;
  readonly abortGraceSec: number;
  readonly maxProvisionAttempts: number;
  readonly retryBackoffSec: readonly number[];
  readonly supportsLifecycleScripts: boolean;
}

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

export function deriveReleaseState(
  execution: ExecutionRecord,
  resources: readonly ExecutionResourceRecord[],
  actionRuns: readonly ExecutionActionRecord[],
): ReleaseState {
  if (execution.releaseAbandonedAt !== null) {
    return 'abandoned';
  }
  const hasUnreleased = resources.some(
    (r) => r.releasedAt === null && r.abandonedAt === null,
  );
  if (hasUnreleased) {
    return 'pending';
  }

  let lastProvisionIndex = -1;
  actionRuns.forEach((a, idx) => {
    if (a.kind === 'provision' && a.startedAt !== null) {
      lastProvisionIndex = idx;
    }
  });

  if (lastProvisionIndex === -1) {
    return 'not_needed';
  }

  const anyMutated = actionRuns.some(
    (a) => a.kind === 'provision' && a.attemptedMutation,
  );
  const allPreAllocClean =
    !anyMutated &&
    resources.length === 0 &&
    actionRuns.every(
      (a) =>
        a.kind !== 'provision' ||
        a.startedAt === null ||
        !['pending', 'running', 'interrupted'].includes(a.status),
    );
  if (allPreAllocClean) {
    return 'not_needed';
  }

  const hasSucceededReleaseSince = actionRuns
    .slice(lastProvisionIndex + 1)
    .some((a) => a.kind === 'release' && a.status === 'succeeded');
  return hasSucceededReleaseSince ? 'released' : 'pending';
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
    actions: actionRuns.map((a) => ({
      id: a.id,
      kind: a.kind,
      status: a.status,
      exitCode: a.exitCode,
      failureReason: a.failureReason,
      failureDetail: a.failureDetail,
      createdAt: a.createdAt.toISOString(),
      startedAt: a.startedAt ? a.startedAt.toISOString() : null,
      finishedAt: a.finishedAt ? a.finishedAt.toISOString() : null,
    })),
    output,
    nextOutputAfterId: output.length > 0 ? output[output.length - 1].id : null,
  };
}

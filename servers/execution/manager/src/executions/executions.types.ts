import type { OwnerType } from '../auth/auth.types.js';
import type { NormalizedDtConfig } from '../dt-configuration/model.js';
import type { ResourceKind } from '../provider-adapters/provider-adapters.types.js';
import type {
  ComputeProviderSnapshot,
  ProviderKind,
} from '../provider-registry/provider-registry.types.js';
import type {
  ExecutionOutcomeUpdate,
  ExecutionStatus,
  ObservedStatus,
  OutcomeReason,
  ReleaseState,
} from './domain/execution-lifecycle.js';

export type {
  ExecutionOutcomeUpdate,
  ExecutionStatus,
  ObservedStatus,
  OutcomeReason,
  ReleaseState,
};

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

export type CommandRejectionReason =
  | 'invalid_status'
  | 'action_in_progress'
  | 'lifecycle_scripts_unsupported'
  | 'save_command_not_configured';

export type CommandReply =
  | { readonly accepted: true; readonly status: ExecutionStatus }
  | { readonly accepted: true; readonly actionId: string }
  | {
      readonly accepted: false;
      readonly reason: CommandRejectionReason;
      readonly message: string;
    };

export type ReconciliationCommandResult =
  | {
      readonly accepted: true;
      readonly kind: 'terminate';
      readonly status: ExecutionStatus;
    }
  | { readonly accepted: true; readonly kind: 'save' }
  | {
      readonly accepted: false;
      readonly reason: CommandRejectionReason;
      readonly message: string;
    };

export interface StatusTransition {
  readonly from: ExecutionStatus;
  readonly to: ExecutionStatus;
  readonly at: Date;
  readonly outcome: ExecutionOutcomeUpdate | null;
}

export interface ScheduledActionSpec {
  readonly id: string;
  readonly kind: ExecutionActionKind;
  readonly createdAt: Date;
}

export interface ReconciliationPlan {
  readonly status?: ExecutionStatus;
  readonly startedRunningAt?: Date;
  readonly terminateRequestedAt?: Date;
  readonly stopCause?: {
    readonly reason: string;
    readonly detail: string | null;
  };
  readonly outcome?: ExecutionOutcomeUpdate;
  readonly nextActionKind?: ExecutionActionKind;
  readonly abortActionIds: readonly string[];
  readonly cancelActionIds: readonly string[];
  readonly interruptActionIds: readonly string[];
  readonly markAbortRequestedActionIds: readonly string[];
  readonly abandonRelease: boolean;
  readonly enqueueGrantRevoke: boolean;
  readonly observeAt?: Date | null;
  readonly nextPassAt?: Date | null;
  readonly statusTransitions: readonly StatusTransition[];
  readonly commandResult?: ReconciliationCommandResult;
}

export interface ExecutionReconciliationConfig {
  readonly startDeadlineSec: number;
  readonly observeIntervalSec: number;
  readonly abortGraceSec: number;
  readonly maxProvisionAttempts: number;
  readonly retryBackoffSec: readonly number[];
  readonly supportsLifecycleScripts: boolean;
}

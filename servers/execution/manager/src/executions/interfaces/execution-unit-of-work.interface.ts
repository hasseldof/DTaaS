import type { OwnerType } from '../../auth/auth.types.js';
import type { NormalizedDtConfig } from '../../dt-configuration/model.js';
import type {
  ObservationOutputChunk,
  ResourceKind,
} from '../../provider-adapters/provider-adapters.types.js';
import type {
  ComputeProviderSnapshot,
  ProviderKind,
} from '../../provider-registry/provider-registry.types.js';
import type {
  ExecutionActionRecord,
  ExecutionActionStatus,
  ExecutionObservationRecord,
  ExecutionRecord,
  ExecutionResourceRecord,
  ExecutionView,
  ObservedStatus,
  ReconciliationPlan,
  ScheduledActionSpec,
} from '../executions.types.js';
import type { IExecutionOutbox } from './job-queue.interface.js';

export interface InsertExecutionInput {
  readonly id: string;
  readonly dtId: string;
  readonly dtVersion: string | null;
  readonly ownerType: OwnerType;
  readonly ownerId: string;
  readonly dtConfig: NormalizedDtConfig;
  readonly computeProviderId: string;
  readonly computeProviderKind: ProviderKind;
  readonly computeProviderSnapshot: ComputeProviderSnapshot;
  readonly deferredWakeMs: number;
}

export interface ApplyDecisionResult {
  readonly updatedSaveActions: readonly ExecutionActionRecord[];
}

export interface ClaimedAction {
  readonly claimed: true;
  readonly action: ExecutionActionRecord;
  readonly execution: ExecutionRecord;
  readonly resources: readonly ExecutionResourceRecord[];
  readonly priorAttemptedMutation: boolean;
  readonly firstAttemptAt: Date;
  readonly priorProvisionSucceeded: boolean;
}

export type StartActionClaim = { readonly claimed: false } | ClaimedAction;

export interface FinishActionOutput {
  readonly source: string;
  readonly content: string;
}

export interface FinishActionInput {
  readonly actionId: string;
  readonly status: Exclude<ExecutionActionStatus, 'pending' | 'running'>;
  readonly resultPhase?: 'pending' | 'running' | null;
  readonly exitCode?: number | null;
  readonly failureReason?: string | null;
  readonly failureDetail?: string | null;
  readonly output?: FinishActionOutput;
  readonly releasedResourceIds?: readonly string[];
}

export interface FinishActionResult {
  readonly execution: ExecutionRecord;
  readonly action: ExecutionActionRecord;
}

export interface SaveObservationInput {
  readonly executionId: string;
  readonly startTs: Date;
  readonly isReachable: boolean;
  readonly failureReason?: string | null;
  readonly observedStatus?: ObservedStatus | null;
  readonly executeStartedAt?: Date | null;
  readonly exitCode?: number | null;
  readonly endReason?: string | null;
  readonly platformDetail?: string | null;
  readonly activeLifecycleScriptHandles?: readonly string[];
  readonly logCursor?: string | null;
  readonly outputChunks?: readonly ObservationOutputChunk[];
}

export interface SaveObservationResult {
  readonly accepted: boolean;
  readonly reachabilityFlippedTo?: boolean;
  readonly execution: ExecutionRecord;
  readonly observation: ExecutionObservationRecord;
}

export interface DueObservation {
  readonly executionId: string;
  readonly computeProviderId: string;
}

export interface IExecutionAggregateTx {
  createStarting(input: InsertExecutionInput): Promise<ExecutionRecord>;
  activateStarting(executionId: string): Promise<ExecutionRecord>;
  deleteUnactivatedExecution(executionId: string): Promise<void>;
  loadForCommand(executionId: string): Promise<ExecutionView | undefined>;
  tryLoadForReconciliation(
    executionId: string,
  ): Promise<ExecutionView | undefined>;
  applyDecision(
    view: ExecutionView,
    plan: ReconciliationPlan,
    scheduledAction: ScheduledActionSpec | null,
  ): Promise<ApplyDecisionResult>;
  markDue(executionId: string): Promise<void>;

  startAction(actionId: string): Promise<StartActionClaim>;
  finishAction(
    input: FinishActionInput,
  ): Promise<FinishActionResult | undefined>;
  interruptAction(actionId: string): Promise<FinishActionResult | undefined>;
  isAbortRequested(actionId: string): Promise<boolean>;
  markAttemptedMutation(actionId: string): Promise<void>;
  recordResource(
    actionId: string,
    executionId: string,
    kind: ResourceKind,
    platformHandle: string,
  ): Promise<void>;
  recordScriptHandle(actionId: string, platformHandle: string): Promise<void>;
  markReleaseRequested(
    actionId: string,
    resourceIds: readonly string[],
  ): Promise<void>;

  saveObservation(input: SaveObservationInput): Promise<SaveObservationResult>;
  claimDueObservations(limit: number): Promise<DueObservation[]>;
}

export interface IExecutionTransaction {
  readonly executions: IExecutionAggregateTx;
  readonly outbox: IExecutionOutbox;
}

export interface IExecutionUnitOfWork {
  run<T>(work: (tx: IExecutionTransaction) => Promise<T>): Promise<T>;
}

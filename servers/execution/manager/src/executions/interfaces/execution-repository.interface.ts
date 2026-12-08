import type { OwnerType, ReadScopeFilter } from '../../auth/auth.types.js';
import type { NormalizedDtConfig } from '../../dt-configuration/model.js';
import type { ExecutionDomainEvent } from '../../mqtt/interfaces/execution-event-publisher.interface.js';
import type {
  ObservationOutputChunk,
  ResourceKind,
} from '../../provider-adapters/provider-adapters.types.js';
import type {
  ComputeProviderSnapshot,
  ProviderKind,
} from '../../provider-registry/provider-registry.types.js';
import type {
  Decision,
  ExecutionActionKind,
  ExecutionActionRecord,
  ExecutionActionStatus,
  ExecutionDetailsDto,
  ExecutionObservationRecord,
  ExecutionRecord,
  ExecutionResourceRecord,
  ExecutionSummaryDto,
  ExecutionView,
  ObservedStatus,
} from '../executions.types.js';

export interface IExecutionTx {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
  executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export interface DueObservation {
  readonly executionId: string;
  readonly computeProviderId: string;
}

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

export interface OutputQueryOptions {
  readonly afterId?: number;
  readonly limit?: number;
}

export interface ExecutionMeta {
  readonly id: string;
  readonly ownerType: OwnerType;
  readonly ownerId: string;
}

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

export interface SaveObservationInput {
  readonly executionId: string;
  readonly startTs: Date;
  readonly isReachable: boolean;
  readonly failureReason?: string | null;
  readonly observedStatus?: ObservedStatus;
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

export interface ClaimedAction {
  readonly action: ExecutionActionRecord;
  readonly execution: ExecutionRecord;
  readonly resources: readonly ExecutionResourceRecord[];
  readonly priorAttemptedMutation: boolean;
  readonly firstAttemptAt: Date;
  readonly priorProvisionSucceeded: boolean;
}

export type StartActionClaim =
  { readonly claimed: false } | ({ readonly claimed: true } & ClaimedAction);

export interface ObservationSnapshot {
  readonly execution: ExecutionRecord;
  readonly resources: readonly ExecutionResourceRecord[];
  readonly observation: ExecutionObservationRecord;
  readonly unconfirmedScriptHandles: readonly string[];
}

export interface IExecutionRepository {
  withTransaction<T>(fn: (tx: IExecutionTx) => Promise<T>): Promise<T>;
  insertExecutionStarting(
    tx: IExecutionTx,
    input: InsertExecutionInput,
  ): Promise<ExecutionRecord>;
  activateStartingExecution(
    tx: IExecutionTx,
    executionId: string,
    startingEvent?: ExecutionDomainEvent,
  ): Promise<ExecutionRecord>;
  deleteUnactivatedExecution(executionId: string): Promise<void>;
  findMeta(id: string): Promise<ExecutionMeta | undefined>;
  findDetails(
    id: string,
    outputOpts?: OutputQueryOptions,
  ): Promise<ExecutionDetailsDto | undefined>;
  list(filter: ReadScopeFilter): Promise<ExecutionSummaryDto[]>;
  lockView(
    tx: IExecutionTx,
    executionId: string,
    mode: 'for_update' | 'skip_locked',
  ): Promise<ExecutionView | undefined>;
  applyDecision(
    tx: IExecutionTx,
    view: ExecutionView,
    decision: Decision,
    resolveActionJobId: (
      actionId: string,
      kind: ExecutionActionKind,
    ) => Promise<string | null>,
  ): Promise<void>;
  markCancelledAt(actionId: string): Promise<void>;
  markDue(executionId: string): Promise<void>;
  listDue(limit: number): Promise<string[]>;
  takeDueObservations(limit: number): Promise<DueObservation[]>;
  hasActiveOrUnsettledForProvider(providerId: string): Promise<boolean>;
  exists(executionId: string): Promise<boolean>;
}

export interface IExecutionFactRecorder {
  getObservationContext(executionId: string): Promise<
    | {
        readonly startTs: Date;
        readonly snapshot: ObservationSnapshot;
      }
    | undefined
  >;
  startAction(actionId: string): Promise<StartActionClaim>;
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
  finishAction(input: FinishActionInput): Promise<void>;
  interruptAction(actionId: string, executionId?: string): Promise<void>;
}

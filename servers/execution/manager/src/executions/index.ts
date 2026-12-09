export {
  buildReachabilityChangedEvent,
  buildSaveUpdatedEvent,
  buildSaveUpdatedEventIfApplicable,
  buildStatusChangedEvent,
  type ExecutionDomainEvent,
  type ExecutionEventSubject,
  type ExecutionOutcomeEventInput,
  type ExecutionOutcomeEventPayload,
  type ReachabilityEventInput,
  type ReachabilitySnapshotEventPayload,
  type SaveActionEventInput,
  type SaveActionSummaryEventPayload,
} from './domain/execution-events.js';
export {
  assertLegalStatusTransition,
  createDefaultObservation,
  deriveObservedOutcome,
  deriveReleaseState,
  findUnconfirmedScriptHandles,
  isLegalStatusTransition,
  isTerminalStatus,
  LEGAL_STATUS_TRANSITIONS,
} from './domain/execution-lifecycle.js';
export { reconcileExecution } from './domain/execution-reconciliation.js';
export {
  resolveActionTimeoutSec,
  type ActionTimeoutSettings,
} from './domain/execution-timeouts.js';
export {
  toExecutionDetailsDto,
  toExecutionSummaryDto,
  type ExecutionActionDto,
  type ExecutionDetailsDto,
  type ExecutionSummaryDto,
} from './dto/executions.dto.js';
export {
  ExecutionActionEnqueueConflictError,
  ExecutionNotFoundError,
  ExecutionQueueNotConfiguredError,
  IllegalExecutionTransitionError,
  UnsupportedActionKindError,
} from './executions.errors.js';
export { default as ExecutionsModule } from './executions.module.js';
export { default as ExecutionsPersistenceModule } from './executions-persistence.module.js';
export { default as ExecutionsService } from './executions.service.js';
export {
  EXECUTION_JOB_QUEUE,
  EXECUTION_READ_REPOSITORY,
  EXECUTION_UNIT_OF_WORK,
} from './executions.tokens.js';
export type {
  CommandRejectionReason,
  CommandReply,
  ExecutionActionKind,
  ExecutionActionRecord,
  ExecutionActionStatus,
  ExecutionCommand,
  ExecutionObservationRecord,
  ExecutionOutcomeUpdate,
  ExecutionOutputEntry,
  ExecutionReconciliationConfig,
  ExecutionRecord,
  ExecutionResourceRecord,
  ExecutionStatus,
  ExecutionView,
  ObservedStatus,
  OutcomeReason,
  ReconciliationCommandResult,
  ReconciliationPlan,
  ReleaseState,
  ScheduledActionSpec,
  StatusTransition,
} from './executions.types.js';
export type {
  ExecutionDetails,
  ExecutionMeta,
  ExecutionSnapshot,
  IExecutionReadRepository,
  ObservationContext,
  ObservationSnapshot,
  OutputQueryOptions,
} from './interfaces/execution-read-repository.interface.js';
export type {
  ApplyDecisionResult,
  ClaimedAction,
  DueObservation,
  FinishActionInput,
  FinishActionOutput,
  FinishActionResult,
  IExecutionTransaction,
  IExecutionUnitOfWork,
  InsertExecutionInput,
  SaveObservationInput,
  SaveObservationResult,
  StartActionClaim,
} from './interfaces/execution-unit-of-work.interface.js';
export type {
  ActionJobPayload,
  DeadLetterPayload,
  ExecutionActionRequest,
  ExecutionJobHandlers,
  ExecutionObservationRequest,
  GrantRevokeJobPayload,
  IExecutionOutbox,
  IJobQueue,
  ObserveJobPayload,
} from './interfaces/job-queue.interface.js';

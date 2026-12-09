import type { OwnerType } from '../../auth/auth.types.js';
import type { NormalizedDtConfig } from '../../dt-configuration/model.js';
import type { ResourceKind } from '../../provider-adapters/provider-adapters.types.js';
import type {
  ComputeProviderSnapshot,
  ProviderKind,
} from '../../provider-registry/provider-registry.types.js';
import type {
  ExecutionActionKind,
  ExecutionActionRecord,
  ExecutionActionStatus,
  ExecutionObservationRecord,
  ExecutionOutputEntry,
  ExecutionRecord,
  ExecutionResourceRecord,
  ExecutionStatus,
  ObservedStatus,
} from '../executions.types.js';

export const EXECUTION_COLUMNS = `
  execution_id, dt_id, dt_version, owner_type, owner_id, dt_config,
  compute_provider_id, compute_provider_kind, compute_provider_snapshot,
  status, started_running_at, outcome_reason, outcome_detail, exit_code,
  outcome_at, terminate_requested_at, stop_reason, stop_detail,
  release_abandoned_at, grant_revoke_enqueued_at, next_pass_at,
  created_at, updated_at
`;

export interface ExecutionRow extends Record<string, unknown> {
  execution_id: string;
  dt_id: string;
  dt_version: string | null;
  owner_type: OwnerType;
  owner_id: string;
  dt_config: NormalizedDtConfig;
  compute_provider_id: string;
  compute_provider_kind: ProviderKind;
  compute_provider_snapshot: ComputeProviderSnapshot;
  status: ExecutionStatus;
  started_running_at: Date | null;
  outcome_reason: string | null;
  outcome_detail: string | null;
  exit_code: number | null;
  outcome_at: Date | null;
  terminate_requested_at: Date | null;
  stop_reason: string | null;
  stop_detail: string | null;
  release_abandoned_at: Date | null;
  grant_revoke_enqueued_at: Date | null;
  next_pass_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface ExecutionActionRow extends Record<string, unknown> {
  execution_action_id: string;
  execution_id: string;
  kind: ExecutionActionKind;
  job_id: string | null;
  status: ExecutionActionStatus;
  result_phase: 'pending' | 'running' | null;
  platform_handle: string | null;
  attempted_mutation: boolean;
  exit_code: number | null;
  failure_reason: string | null;
  failure_detail: string | null;
  created_at: Date;
  abort_requested_at: Date | null;
  cancelled_at: Date | null;
  started_at: Date | null;
  finished_at: Date | null;
}

export interface ExecutionResourceRow extends Record<string, unknown> {
  execution_resource_id: string;
  execution_id: string;
  execution_action_id: string;
  resource_kind: ResourceKind;
  platform_handle: string;
  allocated_at: Date;
  release_requested_at: Date | null;
  released_at: Date | null;
  abandoned_at: Date | null;
}

export interface ExecutionObservationRow extends Record<string, unknown> {
  execution_id: string;
  observe_at: Date | null;
  last_attempt_at: Date | null;
  is_reachable: boolean;
  unreachable_since: Date | null;
  failure_reason: string | null;
  last_observed_at: Date | null;
  observed_status: ObservedStatus | null;
  execute_started_at: Date | null;
  exit_code: number | null;
  end_reason: string | null;
  platform_detail: string | null;
  active_lifecycle_script_handles: string[];
  log_cursor: string | null;
}

export interface ExecutionOutputRow extends Record<string, unknown> {
  execution_output_id: string | number;
  execution_id: string;
  execution_action_id: string | null;
  source: string;
  content: string;
  observed_at: Date;
}

function toDate(value: Date | string | null): Date | null {
  if (value === null) return null;
  return value instanceof Date ? value : new Date(value);
}

export function mapExecutionRow(row: ExecutionRow): ExecutionRecord {
  return {
    id: row.execution_id,
    dtId: row.dt_id,
    dtVersion: row.dt_version,
    ownerType: row.owner_type,
    ownerId: row.owner_id,
    dtConfig: row.dt_config,
    computeProviderId: row.compute_provider_id,
    computeProviderKind: row.compute_provider_kind,
    computeProviderSnapshot: row.compute_provider_snapshot,
    status: row.status,
    startedRunningAt: toDate(row.started_running_at),
    outcomeReason: row.outcome_reason,
    outcomeDetail: row.outcome_detail,
    exitCode: row.exit_code,
    outcomeAt: toDate(row.outcome_at),
    terminateRequestedAt: toDate(row.terminate_requested_at),
    stopReason: row.stop_reason,
    stopDetail: row.stop_detail,
    releaseAbandonedAt: toDate(row.release_abandoned_at),
    grantRevokeEnqueuedAt: toDate(row.grant_revoke_enqueued_at),
    nextPassAt: toDate(row.next_pass_at),
    createdAt: toDate(row.created_at) as Date,
    updatedAt: toDate(row.updated_at) as Date,
  };
}

export function mapExecutionActionRow(
  row: ExecutionActionRow,
): ExecutionActionRecord {
  return {
    id: row.execution_action_id,
    executionId: row.execution_id,
    kind: row.kind,
    status: row.status,
    resultPhase: row.result_phase,
    platformHandle: row.platform_handle,
    attemptedMutation: row.attempted_mutation,
    exitCode: row.exit_code,
    failureReason: row.failure_reason,
    failureDetail: row.failure_detail,
    createdAt: toDate(row.created_at) as Date,
    abortRequestedAt: toDate(row.abort_requested_at),
    cancelledAt: toDate(row.cancelled_at),
    startedAt: toDate(row.started_at),
    finishedAt: toDate(row.finished_at),
  };
}

export function mapExecutionResourceRow(
  row: ExecutionResourceRow,
): ExecutionResourceRecord {
  return {
    id: row.execution_resource_id,
    executionId: row.execution_id,
    executionActionId: row.execution_action_id,
    resourceKind: row.resource_kind,
    platformHandle: row.platform_handle,
    allocatedAt: toDate(row.allocated_at) as Date,
    releaseRequestedAt: toDate(row.release_requested_at),
    releasedAt: toDate(row.released_at),
    abandonedAt: toDate(row.abandoned_at),
  };
}

export function mapExecutionObservationRow(
  row: ExecutionObservationRow,
): ExecutionObservationRecord {
  return {
    executionId: row.execution_id,
    observeAt: toDate(row.observe_at),
    lastAttemptAt: toDate(row.last_attempt_at),
    isReachable: row.is_reachable,
    unreachableSince: toDate(row.unreachable_since),
    failureReason: row.failure_reason,
    lastObservedAt: toDate(row.last_observed_at),
    observedStatus: row.observed_status,
    executeStartedAt: toDate(row.execute_started_at),
    exitCode: row.exit_code,
    endReason: row.end_reason,
    platformDetail: row.platform_detail,
    activeLifecycleScriptHandles: Array.isArray(
      row.active_lifecycle_script_handles,
    )
      ? row.active_lifecycle_script_handles
      : [],
    logCursor: row.log_cursor,
  };
}

export function mapExecutionOutputRow(
  row: ExecutionOutputRow,
): ExecutionOutputEntry {
  const obsAt = toDate(row.observed_at) as Date;
  return {
    id: Number(row.execution_output_id),
    executionId: row.execution_id,
    executionActionId: row.execution_action_id,
    source: row.source,
    content: row.content,
    observedAt: obsAt.toISOString(),
  };
}

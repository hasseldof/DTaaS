import type { PoolClient } from 'pg';
import type { PgQueryable } from '../../database/pg-transaction.js';
import { createDefaultObservation } from '../domain/execution-lifecycle.js';
import type {
  ExecutionActionRecord,
  ExecutionObservationRecord,
  ExecutionRecord,
  ExecutionResourceRecord,
  ExecutionView,
  ReconciliationPlan,
  ScheduledActionSpec,
} from '../executions.types.js';
import type { ExecutionSnapshot } from '../interfaces/execution-read-repository.interface.js';
import type {
  ApplyDecisionResult,
  InsertExecutionInput,
} from '../interfaces/execution-unit-of-work.interface.js';
import {
  EXECUTION_COLUMNS,
  type ExecutionActionRow,
  type ExecutionObservationRow,
  type ExecutionResourceRow,
  type ExecutionRow,
  mapExecutionActionRow,
  mapExecutionObservationRow,
  mapExecutionResourceRow,
  mapExecutionRow,
} from './pg-execution.mapper.js';

export interface LoadedExecutionChildren {
  readonly resources: readonly ExecutionResourceRecord[];
  readonly actionRuns: readonly ExecutionActionRecord[];
  readonly observation: ExecutionObservationRecord;
}

export async function loadExecutionChildren(
  db: PgQueryable,
  executionId: string,
): Promise<LoadedExecutionChildren> {
  const [resRows, actRows, obsRows] = await Promise.all([
    db.query<ExecutionResourceRow>(
      `SELECT * FROM execution_resource WHERE execution_id = $1 ORDER BY allocated_at ASC`,
      [executionId],
    ),
    db.query<ExecutionActionRow>(
      `SELECT * FROM execution_action WHERE execution_id = $1 ORDER BY created_at ASC`,
      [executionId],
    ),
    db.query<ExecutionObservationRow>(
      `SELECT * FROM execution_observation WHERE execution_id = $1`,
      [executionId],
    ),
  ]);

  return {
    resources: resRows.rows.map(mapExecutionResourceRow),
    actionRuns: actRows.rows.map(mapExecutionActionRow),
    observation: obsRows.rows[0]
      ? mapExecutionObservationRow(obsRows.rows[0])
      : createDefaultObservation(executionId),
  };
}

export async function loadExecutionAggregate(
  db: PgQueryable,
  executionId: string,
): Promise<ExecutionSnapshot | undefined> {
  const execRes = await db.query<ExecutionRow>(
    `SELECT ${EXECUTION_COLUMNS} FROM execution WHERE execution_id = $1`,
    [executionId],
  );
  if (!execRes.rows[0]) return undefined;

  const execution = mapExecutionRow(execRes.rows[0]);
  const children = await loadExecutionChildren(db, execution.id);
  return {
    execution,
    resources: children.resources,
    actionRuns: children.actionRuns,
    observation: children.observation,
  };
}

async function loadExecutionViewForRow(
  client: PoolClient,
  row: ExecutionRow,
): Promise<ExecutionView> {
  const execution = mapExecutionRow(row);
  const [nowRes, children] = await Promise.all([
    client.query<{ now: Date }>(`SELECT now() AS now`),
    loadExecutionChildren(client, execution.id),
  ]);
  const rawNow = nowRes.rows[0]?.now;
  const now = rawNow instanceof Date ? rawNow : new Date(rawNow);
  return {
    now,
    execution,
    resources: children.resources,
    actionRuns: children.actionRuns,
    observation: children.observation,
  };
}

export async function createStartingExecution(
  client: PoolClient,
  input: InsertExecutionInput,
): Promise<ExecutionRecord> {
  const res = await client.query<ExecutionRow>(
    `
    INSERT INTO execution (
      execution_id, dt_id, dt_version, owner_type, owner_id, dt_config,
      compute_provider_id, compute_provider_kind, compute_provider_snapshot,
      status, next_pass_at, created_at, updated_at
    ) VALUES (
      $1, $2, $3, $4, $5, $6,
      $7, $8, $9,
      'starting', now() + make_interval(secs => $10), now(), now()
    )
    RETURNING ${EXECUTION_COLUMNS}
    `,
    [
      input.id,
      input.dtId,
      input.dtVersion,
      input.ownerType,
      input.ownerId,
      JSON.stringify(input.dtConfig),
      input.computeProviderId,
      input.computeProviderKind,
      JSON.stringify(input.computeProviderSnapshot),
      input.deferredWakeMs / 1000,
    ],
  );

  await client.query(
    `INSERT INTO execution_observation (execution_id) VALUES ($1)`,
    [input.id],
  );
  return mapExecutionRow(res.rows[0]);
}

export async function activateStartingExecution(
  client: PoolClient,
  executionId: string,
): Promise<ExecutionRecord> {
  const res = await client.query<ExecutionRow>(
    `
    UPDATE execution
    SET next_pass_at = now(), updated_at = now()
    WHERE execution_id = $1
    RETURNING ${EXECUTION_COLUMNS}
    `,
    [executionId],
  );
  return mapExecutionRow(res.rows[0]);
}

export async function deleteUnactivatedExecution(
  client: PoolClient,
  executionId: string,
): Promise<void> {
  await client.query(`DELETE FROM execution WHERE execution_id = $1`, [
    executionId,
  ]);
}

export async function loadExecutionForCommand(
  client: PoolClient,
  executionId: string,
): Promise<ExecutionView | undefined> {
  await client.query(`SET LOCAL lock_timeout = '3s'`);
  const execRes = await client.query<ExecutionRow>(
    `SELECT ${EXECUTION_COLUMNS} FROM execution WHERE execution_id = $1 FOR UPDATE`,
    [executionId],
  );
  if (!execRes.rows[0]) return undefined;
  return loadExecutionViewForRow(client, execRes.rows[0]);
}

export async function tryLoadExecutionForReconciliation(
  client: PoolClient,
  executionId: string,
): Promise<ExecutionView | undefined> {
  const execRes = await client.query<ExecutionRow>(
    `SELECT ${EXECUTION_COLUMNS} FROM execution WHERE execution_id = $1 FOR UPDATE SKIP LOCKED`,
    [executionId],
  );
  if (!execRes.rows[0]) return undefined;
  return loadExecutionViewForRow(client, execRes.rows[0]);
}

export async function applyExecutionDecision(
  client: PoolClient,
  view: ExecutionView,
  plan: ReconciliationPlan,
  scheduledAction: ScheduledActionSpec | null,
): Promise<ApplyDecisionResult> {
  const id = view.execution.id;
  const updatedSaveActions: ExecutionActionRecord[] = [];

  for (const actionId of plan.abortActionIds) {
    const abortedRes = await client.query<ExecutionActionRow>(
      `
      UPDATE execution_action
      SET status = 'aborted', finished_at = COALESCE(finished_at, now())
      WHERE execution_action_id = $1 AND status = 'pending'
      RETURNING *
      `,
      [actionId],
    );
    if (abortedRes.rows[0]) {
      const mapped = mapExecutionActionRow(abortedRes.rows[0]);
      if (mapped.kind === 'save') {
        updatedSaveActions.push(mapped);
      }
    }
  }

  for (const actionId of plan.markAbortRequestedActionIds) {
    await client.query(
      `
      UPDATE execution_action
      SET abort_requested_at = COALESCE(abort_requested_at, now())
      WHERE execution_action_id = $1 AND status = 'running'
      `,
      [actionId],
    );
  }

  for (const actionId of plan.cancelActionIds) {
    await client.query(
      `
      UPDATE execution_action
      SET cancelled_at = COALESCE(cancelled_at, now())
      WHERE execution_action_id = $1
      `,
      [actionId],
    );
  }

  for (const actionId of plan.interruptActionIds) {
    const interruptedRes = await client.query<ExecutionActionRow>(
      `
      UPDATE execution_action
      SET status = 'interrupted', finished_at = COALESCE(finished_at, now())
      WHERE execution_action_id = $1 AND status = 'running'
      RETURNING *
      `,
      [actionId],
    );
    if (interruptedRes.rows[0]) {
      const mapped = mapExecutionActionRow(interruptedRes.rows[0]);
      if (mapped.kind === 'save') {
        updatedSaveActions.push(mapped);
      }
    }
  }

  if (plan.abandonRelease) {
    await client.query(
      `
      UPDATE execution_resource
      SET abandoned_at = COALESCE(abandoned_at, now())
      WHERE execution_id = $1 AND released_at IS NULL AND abandoned_at IS NULL
      `,
      [id],
    );
  }

  if (scheduledAction) {
    await client.query(
      `
      INSERT INTO execution_action (
        execution_action_id, execution_id, kind, job_id, status, created_at
      ) VALUES ($1, $2, $3, $4, 'pending', now())
      `,
      [scheduledAction.id, id, scheduledAction.kind, scheduledAction.id],
    );
  }

  if (plan.observeAt !== undefined) {
    await client.query(
      `UPDATE execution_observation SET observe_at = $2 WHERE execution_id = $1`,
      [id, plan.observeAt],
    );
  }

  await client.query(
    `
    UPDATE execution
    SET status = COALESCE($2, status),
        started_running_at = COALESCE($3, started_running_at),
        terminate_requested_at = COALESCE($4, terminate_requested_at),
        stop_reason = COALESCE($5, stop_reason),
        stop_detail = COALESCE($6, stop_detail),
        outcome_reason = COALESCE($7, outcome_reason),
        outcome_detail = COALESCE($8, outcome_detail),
        exit_code = COALESCE($9, exit_code),
        outcome_at = COALESCE($10, outcome_at),
        release_abandoned_at = CASE WHEN $11 THEN COALESCE(release_abandoned_at, now()) ELSE release_abandoned_at END,
        grant_revoke_enqueued_at = CASE WHEN $12 THEN COALESCE(grant_revoke_enqueued_at, now()) ELSE grant_revoke_enqueued_at END,
        next_pass_at = $13,
        updated_at = now()
    WHERE execution_id = $1
    `,
    [
      id,
      plan.status ?? null,
      plan.startedRunningAt ?? null,
      plan.terminateRequestedAt ?? null,
      plan.stopCause?.reason ?? null,
      plan.stopCause?.detail ?? null,
      plan.outcome ? String(plan.outcome.reason) : null,
      plan.outcome?.detail ?? null,
      plan.outcome?.exitCode ?? null,
      plan.outcome?.at ?? null,
      plan.abandonRelease,
      plan.enqueueGrantRevoke,
      plan.nextPassAt ?? null,
    ],
  );

  return { updatedSaveActions };
}

export async function markExecutionDue(
  client: PoolClient,
  executionId: string,
): Promise<void> {
  await client.query(
    `
    UPDATE execution
    SET next_pass_at = LEAST(COALESCE(next_pass_at, now()), now())
    WHERE execution_id = $1
    `,
    [executionId],
  );
}

import type { PoolClient } from 'pg';
import { generateUuidV7 } from '../../common/utils/uuidv7.js';
import type { ResourceKind } from '../../provider-adapters/provider-adapters.types.js';
import type {
  FinishActionInput,
  FinishActionResult,
  StartActionClaim,
} from '../interfaces/execution-unit-of-work.interface.js';
import {
  type ExecutionActionRow,
  type ExecutionResourceRow,
  type ExecutionRow,
  mapExecutionActionRow,
  mapExecutionResourceRow,
  mapExecutionRow,
} from './pg-execution.mapper.js';

export async function startExecutionAction(
  client: PoolClient,
  actionId: string,
): Promise<StartActionClaim> {
  const parentRes = await client.query<ExecutionRow>(
    `
    SELECT ex.*
    FROM execution ex
    JOIN execution_action act ON act.execution_id = ex.execution_id
    WHERE act.execution_action_id = $1
    FOR UPDATE OF ex
    `,
    [actionId],
  );
  if (!parentRes.rows[0]) return { claimed: false };

  const execution = mapExecutionRow(parentRes.rows[0]);
  const actRes = await client.query<ExecutionActionRow>(
    `SELECT * FROM execution_action WHERE execution_action_id = $1`,
    [actionId],
  );
  const actionRow = actRes.rows[0];
  if (
    !actionRow ||
    actionRow.status !== 'pending' ||
    actionRow.abort_requested_at
  ) {
    return { claimed: false };
  }

  const updatedAct = await client.query<ExecutionActionRow>(
    `
    UPDATE execution_action
    SET status = 'running', started_at = now()
    WHERE execution_action_id = $1 AND status = 'pending'
    RETURNING *
    `,
    [actionId],
  );
  const claimedAction = mapExecutionActionRow(updatedAct.rows[0]);

  const [resRows, actRows] = await Promise.all([
    client.query<ExecutionResourceRow>(
      `SELECT * FROM execution_resource WHERE execution_id = $1 ORDER BY allocated_at ASC`,
      [execution.id],
    ),
    client.query<ExecutionActionRow>(
      `SELECT * FROM execution_action WHERE execution_id = $1 ORDER BY created_at ASC`,
      [execution.id],
    ),
  ]);
  const provRuns = actRows.rows
    .map(mapExecutionActionRow)
    .filter((a) => a.kind === 'provision');

  return {
    claimed: true,
    action: claimedAction,
    execution,
    resources: resRows.rows.map(mapExecutionResourceRow),
    priorAttemptedMutation: provRuns.some((p) => p.attemptedMutation),
    firstAttemptAt: provRuns[0]?.createdAt ?? execution.createdAt,
    priorProvisionSucceeded: provRuns.some((p) => p.status === 'succeeded'),
  };
}

export async function isActionAbortRequested(
  client: PoolClient,
  actionId: string,
): Promise<boolean> {
  const res = await client.query<{ abort_requested: boolean }>(
    `
    SELECT (abort_requested_at IS NOT NULL) AS abort_requested
    FROM execution_action
    WHERE execution_action_id = $1
    `,
    [actionId],
  );
  return Boolean(res.rows[0]?.abort_requested);
}

export async function markActionAttemptedMutation(
  client: PoolClient,
  actionId: string,
): Promise<void> {
  await client.query(
    `
    UPDATE execution_action
    SET attempted_mutation = TRUE
    WHERE execution_action_id = $1 AND status = 'running'
    `,
    [actionId],
  );
}

export async function recordExecutionResource(
  client: PoolClient,
  actionId: string,
  executionId: string,
  kind: ResourceKind,
  platformHandle: string,
): Promise<void> {
  await client.query(
    `
    INSERT INTO execution_resource (
      execution_resource_id, execution_id, execution_action_id,
      resource_kind, platform_handle, allocated_at
    )
    SELECT $1, $2, $3, $4, $5, now()
    WHERE EXISTS (
      SELECT 1 FROM execution_action
      WHERE execution_action_id = $3 AND status = 'running'
    )
    `,
    [generateUuidV7(), executionId, actionId, kind, platformHandle],
  );
}

export async function recordActionScriptHandle(
  client: PoolClient,
  actionId: string,
  platformHandle: string,
): Promise<void> {
  await client.query(
    `
    UPDATE execution_action
    SET platform_handle = $2
    WHERE execution_action_id = $1 AND status = 'running'
    `,
    [actionId, platformHandle],
  );
}

export async function markActionReleaseRequested(
  client: PoolClient,
  actionId: string,
  resourceIds: readonly string[],
): Promise<void> {
  if (resourceIds.length === 0) return;
  await client.query(
    `
    UPDATE execution_resource
    SET release_requested_at = COALESCE(release_requested_at, now())
    WHERE execution_resource_id = ANY($1::uuid[])
      AND EXISTS (
        SELECT 1 FROM execution_action
        WHERE execution_action_id = $2 AND status = 'running'
      )
    `,
    [resourceIds, actionId],
  );
}

export async function finishExecutionAction(
  client: PoolClient,
  input: FinishActionInput,
): Promise<FinishActionResult | undefined> {
  const parentRes = await client.query<ExecutionRow>(
    `
    SELECT ex.*
    FROM execution ex
    JOIN execution_action act ON act.execution_id = ex.execution_id
    WHERE act.execution_action_id = $1
    FOR UPDATE OF ex
    `,
    [input.actionId],
  );
  if (!parentRes.rows[0]) return undefined;
  const execution = mapExecutionRow(parentRes.rows[0]);

  const actRes = await client.query<ExecutionActionRow>(
    `
    UPDATE execution_action
    SET status = $2,
        result_phase = $3,
        exit_code = $4,
        failure_reason = $5,
        failure_detail = $6,
        finished_at = clock_timestamp()
    WHERE execution_action_id = $1 AND status IN ('pending', 'running')
    RETURNING *
    `,
    [
      input.actionId,
      input.status,
      input.resultPhase ?? null,
      input.exitCode ?? null,
      input.failureReason ?? null,
      input.failureDetail ?? null,
    ],
  );
  if (!actRes.rows[0]) return undefined;

  if (input.output && input.output.content) {
    await client.query(
      `
      INSERT INTO execution_output (
        execution_id, execution_action_id, source, content, observed_at
      ) VALUES ($1, $2, $3, $4, now())
      `,
      [execution.id, input.actionId, input.output.source, input.output.content],
    );
  }

  if (input.releasedResourceIds && input.releasedResourceIds.length > 0) {
    await client.query(
      `
      UPDATE execution_resource
      SET released_at = COALESCE(released_at, now())
      WHERE execution_resource_id = ANY($1::uuid[])
        AND execution_id = $2
      `,
      [input.releasedResourceIds, execution.id],
    );
  }

  const updated = mapExecutionActionRow(actRes.rows[0]);
  await client.query(
    `UPDATE execution SET next_pass_at = now() WHERE execution_id = $1`,
    [execution.id],
  );

  return { execution, action: updated };
}

export async function interruptExecutionAction(
  client: PoolClient,
  actionId: string,
): Promise<FinishActionResult | undefined> {
  return finishExecutionAction(client, {
    actionId,
    status: 'interrupted',
    failureReason: 'interrupted',
    failureDetail: 'Worker interrupted before completing action',
  });
}

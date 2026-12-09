import type { PoolClient } from 'pg';
import type {
  DueObservation,
  SaveObservationInput,
  SaveObservationResult,
} from '../interfaces/execution-unit-of-work.interface.js';
import {
  EXECUTION_COLUMNS,
  type ExecutionObservationRow,
  type ExecutionRow,
  mapExecutionObservationRow,
  mapExecutionRow,
} from './pg-execution.mapper.js';

export async function saveExecutionObservation(
  client: PoolClient,
  input: SaveObservationInput,
): Promise<SaveObservationResult> {
  const execRes = await client.query<ExecutionRow>(
    `SELECT ${EXECUTION_COLUMNS} FROM execution WHERE execution_id = $1 FOR UPDATE`,
    [input.executionId],
  );
  const execution = mapExecutionRow(execRes.rows[0]);
  const obsRes = await client.query<ExecutionObservationRow>(
    `SELECT * FROM execution_observation WHERE execution_id = $1 FOR UPDATE`,
    [input.executionId],
  );
  const prevObs = mapExecutionObservationRow(obsRes.rows[0]);

  if (
    prevObs.lastAttemptAt &&
    input.startTs.getTime() <= prevObs.lastAttemptAt.getTime()
  ) {
    return {
      accepted: false,
      execution,
      observation: prevObs,
    };
  }

  const flipped = prevObs.isReachable !== input.isReachable;
  const updatedRes = input.isReachable
    ? await client.query<ExecutionObservationRow>(
        `
        UPDATE execution_observation
        SET last_attempt_at = clock_timestamp(),
            is_reachable = TRUE,
            unreachable_since = NULL,
            failure_reason = NULL,
            last_observed_at = clock_timestamp(),
            observed_status = $2,
            execute_started_at = COALESCE($3, execute_started_at),
            exit_code = $4,
            end_reason = $5,
            platform_detail = $6,
            active_lifecycle_script_handles = $7,
            log_cursor = COALESCE($8, log_cursor)
        WHERE execution_id = $1
        RETURNING *
        `,
        [
          input.executionId,
          input.observedStatus ?? prevObs.observedStatus,
          input.executeStartedAt ?? null,
          input.exitCode ?? null,
          input.endReason ?? null,
          input.platformDetail ?? null,
          JSON.stringify(input.activeLifecycleScriptHandles ?? []),
          input.logCursor ?? null,
        ],
      )
    : await client.query<ExecutionObservationRow>(
        `
        UPDATE execution_observation
        SET last_attempt_at = clock_timestamp(),
            is_reachable = FALSE,
            unreachable_since = COALESCE(unreachable_since, clock_timestamp()),
            failure_reason = $2,
            platform_detail = COALESCE($3, platform_detail)
        WHERE execution_id = $1
        RETURNING *
        `,
        [
          input.executionId,
          input.failureReason ?? 'unreachable',
          input.platformDetail ?? null,
        ],
      );

  const newObs = mapExecutionObservationRow(updatedRes.rows[0]);

  if (input.isReachable && input.outputChunks) {
    for (const chunk of input.outputChunks) {
      if (!chunk.content) continue;
      await client.query(
        `
        INSERT INTO execution_output (
          execution_id, execution_action_id, source, content, observed_at
        ) VALUES ($1, NULL, $2, $3, now())
        `,
        [input.executionId, chunk.source, chunk.content],
      );
    }
  }

  await client.query(
    `UPDATE execution SET next_pass_at = now() WHERE execution_id = $1`,
    [input.executionId],
  );

  return {
    accepted: true,
    reachabilityFlippedTo: flipped ? input.isReachable : undefined,
    execution,
    observation: newObs,
  };
}

export async function claimDueExecutionObservations(
  client: PoolClient,
  limit: number,
): Promise<DueObservation[]> {
  const res = await client.query<{
    execution_id: string;
    compute_provider_id: string;
  }>(
    `
    SELECT obs.execution_id, ex.compute_provider_id
    FROM execution_observation obs
    JOIN execution ex ON ex.execution_id = obs.execution_id
    WHERE obs.observe_at IS NOT NULL AND obs.observe_at <= now()
    ORDER BY obs.observe_at ASC
    FOR UPDATE OF obs SKIP LOCKED
    LIMIT $1
    `,
    [limit],
  );
  if (res.rows.length === 0) return [];
  const ids = res.rows.map((r) => r.execution_id);
  await client.query(
    `UPDATE execution_observation SET observe_at = NULL WHERE execution_id = ANY($1::uuid[])`,
    [ids],
  );
  return res.rows.map((r) => ({
    executionId: r.execution_id,
    computeProviderId: r.compute_provider_id,
  }));
}

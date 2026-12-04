import type { Pool, PoolClient } from 'pg';
import { AppError } from '../../common/errors/app.error.js';
import type {
  ExecutionObservationRecord,
  ExecutionRecord,
  ExecutionView,
} from '../executions.types.js';
import type { IExecutionTx } from '../interfaces/execution-repository.interface.js';
import {
  type ExecutionActionRow,
  type ExecutionObservationRow,
  type ExecutionResourceRow,
  type ExecutionRow,
  mapExecutionActionRow,
  mapExecutionObservationRow,
  mapExecutionResourceRow,
  mapExecutionRow,
} from './pg-execution.mappers.js';

export interface QueryRunner {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
}

export const EXECUTION_COLUMNS = `
  execution_id, dt_id, dt_version, owner_type, owner_id, dt_config,
  compute_provider_id, compute_provider_kind, compute_provider_snapshot,
  status, started_running_at, outcome_reason, outcome_detail, exit_code,
  outcome_at, terminate_requested_at, stop_reason, stop_detail,
  release_abandoned_at, grant_revoke_enqueued_at, next_pass_at,
  created_at, updated_at
`;

export function requireExecutionsPool(pool?: Pool): Pool {
  if (!pool) {
    throw new AppError(
      'service_unavailable',
      'Executions database pool is not configured',
    );
  }
  return pool;
}

export function getQueryRunner(
  pool: Pool | undefined,
  tx: IExecutionTx | null,
): QueryRunner {
  if (tx) return tx;
  const activePool = requireExecutionsPool(pool);
  return {
    query: <Row extends Record<string, unknown>>(
      text: string,
      values?: readonly unknown[],
    ) => activePool.query<Row>(text, values ? [...values] : undefined),
  };
}

export async function runExecutionTx<T>(
  pool: Pool | undefined,
  fn: (tx: IExecutionTx) => Promise<T>,
): Promise<T> {
  const client: PoolClient = await requireExecutionsPool(pool).connect();
  const tx: IExecutionTx = {
    query: (text, values) =>
      client.query(text, values ? [...values] : undefined),
    executeSql: (text, values) => client.query(text, values),
  };
  try {
    await client.query('BEGIN');
    const result = await fn(tx);
    await client.query('COMMIT');
    return result;
  } catch (error: unknown) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export function defaultObservation(
  executionId: string,
): ExecutionObservationRecord {
  return {
    executionId,
    observeAt: null,
    lastAttemptAt: null,
    isReachable: true,
    unreachableSince: null,
    failureReason: null,
    lastObservedAt: null,
    observedStatus: null,
    executeStartedAt: null,
    exitCode: null,
    endReason: null,
    platformDetail: null,
    activeLifecycleScriptHandles: [],
    logCursor: null,
  };
}

export async function loadChildrenAndNow(
  runner: QueryRunner,
  execution: ExecutionRecord,
): Promise<ExecutionView> {
  const [nowRes, resRows, actRows, obsRows] = await Promise.all([
    runner.query<{ now: Date }>(`SELECT now() AS now`),
    runner.query<ExecutionResourceRow>(
      `SELECT * FROM execution_resource WHERE execution_id = $1 ORDER BY allocated_at ASC`,
      [execution.id],
    ),
    runner.query<ExecutionActionRow>(
      `SELECT * FROM execution_action WHERE execution_id = $1 ORDER BY created_at ASC`,
      [execution.id],
    ),
    runner.query<ExecutionObservationRow>(
      `SELECT * FROM execution_observation WHERE execution_id = $1`,
      [execution.id],
    ),
  ]);
  const rawNow = nowRes.rows[0]?.now;
  const now = rawNow instanceof Date ? rawNow : new Date(rawNow);
  return {
    now,
    execution,
    resources: resRows.rows.map(mapExecutionResourceRow),
    actionRuns: actRows.rows.map(mapExecutionActionRow),
    observation: obsRows.rows[0]
      ? mapExecutionObservationRow(obsRows.rows[0])
      : defaultObservation(execution.id),
  };
}

export async function loadExecutionView(
  runner: QueryRunner,
  executionId: string,
): Promise<ExecutionView | undefined> {
  const execRes = await runner.query<ExecutionRow>(
    `SELECT ${EXECUTION_COLUMNS} FROM execution WHERE execution_id = $1`,
    [executionId],
  );
  if (!execRes.rows[0]) return undefined;
  return loadChildrenAndNow(runner, mapExecutionRow(execRes.rows[0]));
}

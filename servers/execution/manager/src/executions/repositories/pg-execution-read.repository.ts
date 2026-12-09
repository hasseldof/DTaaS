import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Pool } from 'pg';
import type { ReadScopeFilter } from '../../auth/auth.types.js';
import { EXECUTIONS_PG_POOL } from '../../database/database.tokens.js';
import { requirePgPool } from '../../database/pg-transaction.js';
import {
  createDefaultObservation,
  findUnconfirmedScriptHandles,
} from '../domain/execution-lifecycle.js';
import type {
  ExecutionDetails,
  ExecutionMeta,
  ExecutionSnapshot,
  IExecutionReadRepository,
  ObservationContext,
  OutputQueryOptions,
} from '../interfaces/execution-read-repository.interface.js';
import { loadExecutionAggregate } from './pg-execution-aggregate.js';
import {
  EXECUTION_COLUMNS,
  type ExecutionActionRow,
  type ExecutionObservationRow,
  type ExecutionOutputRow,
  type ExecutionResourceRow,
  type ExecutionRow,
  mapExecutionActionRow,
  mapExecutionObservationRow,
  mapExecutionOutputRow,
  mapExecutionResourceRow,
  mapExecutionRow,
} from './pg-execution.mapper.js';

@Injectable()
export default class PgExecutionReadRepository implements IExecutionReadRepository {
  constructor(
    @Optional() @Inject(EXECUTIONS_PG_POOL) private readonly pool?: Pool,
  ) {}

  private requirePool(): Pool {
    return requirePgPool(this.pool, 'Executions');
  }

  async findMeta(id: string): Promise<ExecutionMeta | undefined> {
    const res = await this.requirePool().query<{
      execution_id: string;
      owner_type: 'user';
      owner_id: string;
    }>(
      `SELECT execution_id, owner_type, owner_id FROM execution WHERE execution_id = $1`,
      [id],
    );
    const row = res.rows[0];
    return row
      ? {
          id: row.execution_id,
          ownerType: row.owner_type,
          ownerId: row.owner_id,
        }
      : undefined;
  }

  async findDetails(
    id: string,
    outputOpts: OutputQueryOptions = {},
  ): Promise<ExecutionDetails | undefined> {
    const pool = this.requirePool();
    const aggregate = await loadExecutionAggregate(pool, id);
    if (!aggregate) return undefined;

    const afterId = outputOpts.afterId ?? 0;
    const limit = Math.min(Math.max(outputOpts.limit ?? 500, 1), 5000);
    const outRes = await pool.query<ExecutionOutputRow>(
      `
      SELECT execution_output_id, execution_id, execution_action_id, source, content, observed_at
      FROM execution_output
      WHERE execution_id = $1 AND execution_output_id > $2
      ORDER BY execution_output_id ASC
      LIMIT $3
      `,
      [id, afterId, limit],
    );

    return {
      ...aggregate,
      output: outRes.rows.map(mapExecutionOutputRow),
    };
  }

  async list(filter: ReadScopeFilter): Promise<ExecutionSnapshot[]> {
    const pool = this.requirePool();
    const execRes = await pool.query<ExecutionRow>(
      `
      SELECT ${EXECUTION_COLUMNS}
      FROM execution
      WHERE owner_type = 'user' AND owner_id = $1
      ORDER BY created_at DESC
      `,
      [filter.userId],
    );
    if (execRes.rows.length === 0) return [];

    const ids = execRes.rows.map((r) => r.execution_id);
    const [resRows, actRows, obsRows] = await Promise.all([
      pool.query<ExecutionResourceRow>(
        `SELECT * FROM execution_resource WHERE execution_id = ANY($1::uuid[])`,
        [ids],
      ),
      pool.query<ExecutionActionRow>(
        `SELECT * FROM execution_action WHERE execution_id = ANY($1::uuid[]) ORDER BY created_at ASC`,
        [ids],
      ),
      pool.query<ExecutionObservationRow>(
        `SELECT * FROM execution_observation WHERE execution_id = ANY($1::uuid[])`,
        [ids],
      ),
    ]);

    const resByExec = groupBy(resRows.rows.map(mapExecutionResourceRow));
    const actByExec = groupBy(actRows.rows.map(mapExecutionActionRow));
    const obsByExec = new Map(
      obsRows.rows
        .map(mapExecutionObservationRow)
        .map((o) => [o.executionId, o]),
    );

    return execRes.rows.map((row) => {
      const execution = mapExecutionRow(row);
      return {
        execution,
        resources: resByExec.get(execution.id) ?? [],
        actionRuns: actByExec.get(execution.id) ?? [],
        observation:
          obsByExec.get(execution.id) ?? createDefaultObservation(execution.id),
      };
    });
  }

  async getObservationContext(
    executionId: string,
  ): Promise<ObservationContext | undefined> {
    const pool = this.requirePool();
    const [timeRes, aggregate] = await Promise.all([
      pool.query<{ now: Date }>(`SELECT clock_timestamp() AS now`),
      loadExecutionAggregate(pool, executionId),
    ]);
    if (!aggregate) return undefined;

    const rawNow = timeRes.rows[0]?.now;
    const startTs = rawNow instanceof Date ? rawNow : new Date(rawNow);
    return {
      startTs,
      snapshot: {
        execution: aggregate.execution,
        resources: aggregate.resources,
        observation: aggregate.observation,
        unconfirmedScriptHandles: findUnconfirmedScriptHandles(
          aggregate.actionRuns,
          aggregate.observation,
        ),
      },
    };
  }

  async listDue(limit: number): Promise<string[]> {
    const res = await this.requirePool().query<{ execution_id: string }>(
      `
      SELECT execution_id
      FROM execution
      WHERE next_pass_at IS NOT NULL AND next_pass_at <= now()
      ORDER BY next_pass_at ASC
      LIMIT $1
      `,
      [limit],
    );
    return res.rows.map((r) => r.execution_id);
  }

  async hasActiveOrUnsettledForProvider(providerId: string): Promise<boolean> {
    const res = await this.requirePool().query<{ exists: boolean }>(
      `
      SELECT EXISTS(
        SELECT 1
        FROM execution
        WHERE compute_provider_id = $1
          AND (
            status IN ('starting', 'running', 'terminating')
            OR grant_revoke_enqueued_at IS NULL
          )
      ) AS exists
      `,
      [providerId],
    );
    return Boolean(res.rows[0]?.exists);
  }

  async exists(executionId: string): Promise<boolean> {
    const res = await this.requirePool().query<{ exists: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM execution WHERE execution_id = $1) AS exists`,
      [executionId],
    );
    return Boolean(res.rows[0]?.exists);
  }
}

function groupBy<T extends { readonly executionId: string }>(
  items: readonly T[],
): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const list = map.get(item.executionId) ?? [];
    list.push(item);
    map.set(item.executionId, list);
  }
  return map;
}

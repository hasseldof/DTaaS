import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Pool } from 'pg';
import type { ReadScopeFilter } from '../../auth/auth.types.js';
import { generateUuidV7 } from '../../common/utils/uuidv7.js';
import { EXECUTIONS_PG_POOL } from '../../database/database.tokens.js';
import type { ExecutionDomainEvent } from '../../mqtt/interfaces/execution-event-publisher.interface.js';
import { EXECUTION_JOB_QUEUE } from '../executions.tokens.js';
import {
  type Decision,
  type ExecutionActionKind,
  type ExecutionDetailsDto,
  type ExecutionRecord,
  type ExecutionSummaryDto,
  type ExecutionView,
  toExecutionDetailsDto,
  toExecutionSummaryDto,
} from '../executions.types.js';
import type {
  DueObservation,
  ExecutionMeta,
  IExecutionRepository,
  IExecutionTx,
  InsertExecutionInput,
  OutputQueryOptions,
} from '../interfaces/execution-repository.interface.js';
import type { IJobQueue } from '../interfaces/job-queue.interface.js';
import {
  defaultObservation,
  EXECUTION_COLUMNS,
  getQueryRunner,
  loadChildrenAndNow,
  loadExecutionView,
  requireExecutionsPool,
  runExecutionTx,
} from './pg-execution.helpers.js';
import {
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
} from './pg-execution.mappers.js';

@Injectable()
export default class PgExecutionRepository implements IExecutionRepository {
  constructor(
    @Optional() @Inject(EXECUTIONS_PG_POOL) private readonly pool?: Pool,
    @Optional()
    @Inject(EXECUTION_JOB_QUEUE)
    private readonly jobQueue?: IJobQueue,
  ) {}

  async withTransaction<T>(fn: (tx: IExecutionTx) => Promise<T>): Promise<T> {
    return runExecutionTx(this.pool, fn);
  }

  async insertExecutionStarting(
    tx: IExecutionTx,
    input: InsertExecutionInput,
  ): Promise<ExecutionRecord> {
    const res = await tx.query<ExecutionRow>(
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

    await tx.query(
      `INSERT INTO execution_observation (execution_id) VALUES ($1)`,
      [input.id],
    );
    return mapExecutionRow(res.rows[0]);
  }

  async activateStartingExecution(
    tx: IExecutionTx,
    executionId: string,
    startingEvent?: ExecutionDomainEvent,
  ): Promise<ExecutionRecord> {
    const res = await tx.query<ExecutionRow>(
      `
      UPDATE execution
      SET next_pass_at = now(), updated_at = now()
      WHERE execution_id = $1
      RETURNING ${EXECUTION_COLUMNS}
      `,
      [executionId],
    );
    if (startingEvent && this.jobQueue) {
      await this.jobQueue.enqueueEvent(tx, startingEvent);
    }
    return mapExecutionRow(res.rows[0]);
  }

  async deleteUnactivatedExecution(executionId: string): Promise<void> {
    await requireExecutionsPool(this.pool).query(
      `DELETE FROM execution WHERE execution_id = $1`,
      [executionId],
    );
  }

  async findMeta(id: string): Promise<ExecutionMeta | undefined> {
    const res = await requireExecutionsPool(this.pool).query<{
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
  ): Promise<ExecutionDetailsDto | undefined> {
    const view = await loadExecutionView(getQueryRunner(this.pool, null), id);
    if (!view) return undefined;

    const afterId = outputOpts.afterId ?? 0;
    const limit = Math.min(Math.max(outputOpts.limit ?? 500, 1), 5000);
    const outRes = await requireExecutionsPool(
      this.pool,
    ).query<ExecutionOutputRow>(
      `
      SELECT execution_output_id, execution_id, execution_action_id, source, content, observed_at
      FROM execution_output
      WHERE execution_id = $1 AND execution_output_id > $2
      ORDER BY execution_output_id ASC
      LIMIT $3
      `,
      [id, afterId, limit],
    );
    return toExecutionDetailsDto(
      view.execution,
      view.resources,
      view.actionRuns,
      view.observation,
      outRes.rows.map(mapExecutionOutputRow),
    );
  }

  async list(filter: ReadScopeFilter): Promise<ExecutionSummaryDto[]> {
    const pool = requireExecutionsPool(this.pool);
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
      const exec = mapExecutionRow(row);
      return toExecutionSummaryDto(
        exec,
        resByExec.get(exec.id) ?? [],
        actByExec.get(exec.id) ?? [],
        obsByExec.get(exec.id) ?? defaultObservation(exec.id),
      );
    });
  }

  async lockView(
    tx: IExecutionTx,
    executionId: string,
    mode: 'for_update' | 'skip_locked',
  ): Promise<ExecutionView | undefined> {
    if (mode === 'for_update') {
      await tx.query(`SET LOCAL lock_timeout = '3s'`);
    }
    const lockClause =
      mode === 'skip_locked' ? 'FOR UPDATE SKIP LOCKED' : 'FOR UPDATE';
    const execRes = await tx.query<ExecutionRow>(
      `SELECT ${EXECUTION_COLUMNS} FROM execution WHERE execution_id = $1 ${lockClause}`,
      [executionId],
    );
    if (!execRes.rows[0]) return undefined;
    return loadChildrenAndNow(tx, mapExecutionRow(execRes.rows[0]));
  }

  async applyDecision(
    tx: IExecutionTx,
    view: ExecutionView,
    decision: Decision,
    resolveActionJobId: (
      actionId: string,
      kind: ExecutionActionKind,
    ) => Promise<string | null>,
  ): Promise<void> {
    const id = view.execution.id;
    const effectiveStatus = decision.status ?? view.execution.status;

    for (const actionId of decision.abortActionIds) {
      const abortedRes = await tx.query<ExecutionActionRow>(
        `
        UPDATE execution_action
        SET status = 'aborted', finished_at = COALESCE(finished_at, now())
        WHERE execution_action_id = $1 AND status = 'pending'
        RETURNING *
        `,
        [actionId],
      );
      if (abortedRes.rows[0]) {
        await this.maybeEnqueueSaveUpdated(
          tx,
          view.execution,
          effectiveStatus,
          mapExecutionActionRow(abortedRes.rows[0]),
        );
      }
    }

    for (const actionId of decision.markAbortRequestedActionIds) {
      await tx.query(
        `
        UPDATE execution_action
        SET abort_requested_at = COALESCE(abort_requested_at, now())
        WHERE execution_action_id = $1 AND status = 'running'
        `,
        [actionId],
      );
    }

    for (const actionId of decision.interruptActionIds) {
      const interruptedRes = await tx.query<ExecutionActionRow>(
        `
        UPDATE execution_action
        SET status = 'interrupted', finished_at = COALESCE(finished_at, now())
        WHERE execution_action_id = $1 AND status = 'running'
        RETURNING *
        `,
        [actionId],
      );
      if (interruptedRes.rows[0]) {
        await this.maybeEnqueueSaveUpdated(
          tx,
          view.execution,
          effectiveStatus,
          mapExecutionActionRow(interruptedRes.rows[0]),
        );
      }
    }

    if (decision.abandonRelease) {
      await tx.query(
        `
        UPDATE execution_resource
        SET abandoned_at = COALESCE(abandoned_at, now())
        WHERE execution_id = $1 AND released_at IS NULL AND abandoned_at IS NULL
        `,
        [id],
      );
    }

    if (decision.newAction) {
      await tx.query(
        `
        INSERT INTO execution_action (
          execution_action_id, execution_id, kind, status, created_at
        ) VALUES ($1, $2, $3, 'pending', now())
        `,
        [decision.newAction.id, id, decision.newAction.kind],
      );
      const jobId = await resolveActionJobId(
        decision.newAction.id,
        decision.newAction.kind,
      );
      if (jobId) {
        await tx.query(
          `UPDATE execution_action SET job_id = $2 WHERE execution_action_id = $1`,
          [decision.newAction.id, jobId],
        );
      }
    }

    if (decision.observeAt !== undefined) {
      await tx.query(
        `UPDATE execution_observation SET observe_at = $2 WHERE execution_id = $1`,
        [id, decision.observeAt],
      );
    }

    await tx.query(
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
        decision.status ?? null,
        decision.startedRunningAt ?? null,
        decision.terminateRequestedAt ?? null,
        decision.stopCause?.reason ?? null,
        decision.stopCause?.detail ?? null,
        decision.outcome ? String(decision.outcome.reason) : null,
        decision.outcome?.detail ?? null,
        decision.outcome?.exitCode ?? null,
        decision.outcome?.at ?? null,
        decision.abandonRelease,
        decision.enqueueGrantRevoke,
        decision.nextPassAt ?? null,
      ],
    );

    if (this.jobQueue) {
      for (const evt of decision.events) {
        await this.jobQueue.enqueueEvent(tx, evt);
      }
      if (decision.enqueueGrantRevoke) {
        await this.jobQueue.enqueueGrantRevoke(tx, id);
      }
    }
  }

  async markCancelledAt(actionId: string): Promise<void> {
    await requireExecutionsPool(this.pool).query(
      `
      UPDATE execution_action
      SET cancelled_at = COALESCE(cancelled_at, now())
      WHERE execution_action_id = $1
      `,
      [actionId],
    );
  }

  async markDue(executionId: string): Promise<void> {
    await requireExecutionsPool(this.pool).query(
      `
      UPDATE execution
      SET next_pass_at = LEAST(COALESCE(next_pass_at, now()), now())
      WHERE execution_id = $1
      `,
      [executionId],
    );
  }

  async listDue(limit: number): Promise<string[]> {
    const res = await requireExecutionsPool(this.pool).query<{
      execution_id: string;
    }>(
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

  async takeDueObservations(limit: number): Promise<DueObservation[]> {
    return runExecutionTx(this.pool, async (tx) => {
      const res = await tx.query<{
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
      await tx.query(
        `UPDATE execution_observation SET observe_at = NULL WHERE execution_id = ANY($1::uuid[])`,
        [ids],
      );
      const claimed = res.rows.map((r) => ({
        executionId: r.execution_id,
        computeProviderId: r.compute_provider_id,
      }));
      if (this.jobQueue) {
        for (const item of claimed) {
          await this.jobQueue.enqueueObservation(
            tx,
            item.executionId,
            item.computeProviderId,
          );
        }
      }
      return claimed;
    });
  }

  async hasActiveOrUnsettledForProvider(providerId: string): Promise<boolean> {
    const res = await requireExecutionsPool(this.pool).query<{
      exists: boolean;
    }>(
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
    const res = await requireExecutionsPool(this.pool).query<{
      exists: boolean;
    }>(
      `SELECT EXISTS(SELECT 1 FROM execution WHERE execution_id = $1) AS exists`,
      [executionId],
    );
    return Boolean(res.rows[0]?.exists);
  }

  private async maybeEnqueueSaveUpdated(
    tx: IExecutionTx,
    execution: ExecutionRecord,
    effectiveStatus: ExecutionRecord['status'],
    updated: ReturnType<typeof mapExecutionActionRow>,
  ): Promise<void> {
    if (updated.kind !== 'save' || !this.jobQueue) return;
    const finishedIso =
      updated.finishedAt?.toISOString() ?? new Date().toISOString();
    await this.jobQueue.enqueueEvent(tx, {
      eventId: generateUuidV7(),
      eventType: 'execution.save_updated',
      executionId: execution.id,
      ownerId: execution.ownerId,
      dtId: execution.dtId,
      status: effectiveStatus,
      save: {
        actionId: updated.id,
        status: updated.status,
        exitCode: updated.exitCode,
        failureReason: updated.failureReason,
        startedAt: updated.startedAt ? updated.startedAt.toISOString() : null,
        finishedAt: finishedIso,
      },
      occurredAt: finishedIso,
    });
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

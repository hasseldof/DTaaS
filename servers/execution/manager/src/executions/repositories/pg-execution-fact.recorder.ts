import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Pool } from 'pg';
import { generateUuidV7 } from '../../common/utils/uuidv7.js';
import { EXECUTIONS_PG_POOL } from '../../database/database.tokens.js';
import type { ResourceKind } from '../../provider-adapters/provider-adapters.types.js';
import { EXECUTION_JOB_QUEUE } from '../executions.tokens.js';
import type {
  FinishActionInput,
  IExecutionFactRecorder,
  ObservationSnapshot,
  SaveObservationInput,
  SaveObservationResult,
  StartActionClaim,
} from '../interfaces/execution-repository.interface.js';
import type { IJobQueue } from '../interfaces/job-queue.interface.js';
import {
  EXECUTION_COLUMNS,
  loadChildrenAndNow,
  loadExecutionView,
  requireExecutionsPool,
  runExecutionTx,
} from './pg-execution.helpers.js';
import {
  type ExecutionActionRow,
  type ExecutionObservationRow,
  type ExecutionRow,
  mapExecutionActionRow,
  mapExecutionObservationRow,
  mapExecutionRow,
} from './pg-execution.mappers.js';

const UNCONFIRMED_SCRIPT_STATUSES = new Set([
  'timed_out',
  'interrupted',
  'aborted',
  'unreachable',
]);

@Injectable()
export default class PgExecutionFactRecorder implements IExecutionFactRecorder {
  constructor(
    @Optional() @Inject(EXECUTIONS_PG_POOL) private readonly pool?: Pool,
    @Optional()
    @Inject(EXECUTION_JOB_QUEUE)
    private readonly jobQueue?: IJobQueue,
  ) {}

  async getObservationContext(executionId: string): Promise<
    | {
        readonly startTs: Date;
        readonly snapshot: ObservationSnapshot;
      }
    | undefined
  > {
    return runExecutionTx(this.pool, async (tx) => {
      const timeRes = await tx.query<{ now: Date }>(
        `SELECT clock_timestamp() AS now`,
      );
      const startTs =
        timeRes.rows[0]?.now instanceof Date
          ? timeRes.rows[0].now
          : new Date(timeRes.rows[0].now);
      const view = await loadExecutionView(tx, executionId);
      if (!view) return undefined;

      const lastObsAt = view.observation.lastObservedAt?.getTime() ?? -1;
      const unconfirmed = view.actionRuns
        .filter(
          (a) =>
            (a.kind === 'save' || a.kind === 'terminate') &&
            a.platformHandle !== null &&
            UNCONFIRMED_SCRIPT_STATUSES.has(a.status) &&
            lastObsAt <= (a.finishedAt?.getTime() ?? 0),
        )
        .map((a) => a.platformHandle as string);
      const mergedHandles = [
        ...new Set([
          ...view.observation.activeLifecycleScriptHandles,
          ...unconfirmed,
        ]),
      ];

      return {
        startTs,
        snapshot: {
          execution: view.execution,
          resources: view.resources,
          observation: view.observation,
          unconfirmedScriptHandles: mergedHandles,
        },
      };
    });
  }

  async startAction(actionId: string): Promise<StartActionClaim> {
    return runExecutionTx(this.pool, async (tx) => {
      const parentRes = await tx.query<ExecutionRow>(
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
      const actRes = await tx.query<ExecutionActionRow>(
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

      const updatedAct = await tx.query<ExecutionActionRow>(
        `
        UPDATE execution_action
        SET status = 'running', started_at = now()
        WHERE execution_action_id = $1 AND status = 'pending'
        RETURNING *
        `,
        [actionId],
      );
      const claimedAction = mapExecutionActionRow(updatedAct.rows[0]);
      const view = await loadChildrenAndNow(tx, execution);

      if (claimedAction.kind === 'save' && this.jobQueue) {
        await this.jobQueue.enqueueEvent(tx, {
          eventId: generateUuidV7(view.now.getTime()),
          eventType: 'execution.save_updated',
          executionId: execution.id,
          ownerId: execution.ownerId,
          dtId: execution.dtId,
          status: execution.status,
          save: {
            actionId: claimedAction.id,
            status: 'running',
            exitCode: null,
            failureReason: null,
            startedAt:
              claimedAction.startedAt?.toISOString() ?? view.now.toISOString(),
            finishedAt: null,
          },
          occurredAt: view.now.toISOString(),
        });
      }

      const provRuns = view.actionRuns.filter((a) => a.kind === 'provision');
      return {
        claimed: true,
        action: claimedAction,
        execution,
        resources: view.resources,
        priorAttemptedMutation: provRuns.some((p) => p.attemptedMutation),
        firstAttemptAt: provRuns[0]?.createdAt ?? execution.createdAt,
        priorProvisionSucceeded: provRuns.some((p) => p.status === 'succeeded'),
      };
    });
  }

  async isAbortRequested(actionId: string): Promise<boolean> {
    const res = await requireExecutionsPool(this.pool).query<{
      abort_requested: boolean;
    }>(
      `
      SELECT (abort_requested_at IS NOT NULL) AS abort_requested
      FROM execution_action
      WHERE execution_action_id = $1
      `,
      [actionId],
    );
    return Boolean(res.rows[0]?.abort_requested);
  }

  async markAttemptedMutation(actionId: string): Promise<void> {
    await requireExecutionsPool(this.pool).query(
      `
      UPDATE execution_action
      SET attempted_mutation = TRUE
      WHERE execution_action_id = $1 AND status = 'running'
      `,
      [actionId],
    );
  }

  async recordResource(
    actionId: string,
    executionId: string,
    kind: ResourceKind,
    platformHandle: string,
  ): Promise<void> {
    await requireExecutionsPool(this.pool).query(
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

  async recordScriptHandle(
    actionId: string,
    platformHandle: string,
  ): Promise<void> {
    await requireExecutionsPool(this.pool).query(
      `
      UPDATE execution_action
      SET platform_handle = $2
      WHERE execution_action_id = $1 AND status = 'running'
      `,
      [actionId, platformHandle],
    );
  }

  async markReleaseRequested(
    actionId: string,
    resourceIds: readonly string[],
  ): Promise<void> {
    if (resourceIds.length === 0) return;
    await requireExecutionsPool(this.pool).query(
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

  async saveObservation(
    input: SaveObservationInput,
  ): Promise<SaveObservationResult> {
    return runExecutionTx(this.pool, async (tx) => {
      const execRes = await tx.query<ExecutionRow>(
        `SELECT ${EXECUTION_COLUMNS} FROM execution WHERE execution_id = $1 FOR UPDATE`,
        [input.executionId],
      );
      const execution = mapExecutionRow(execRes.rows[0]);
      const obsRes = await tx.query<ExecutionObservationRow>(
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
        ? await tx.query<ExecutionObservationRow>(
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
        : await tx.query<ExecutionObservationRow>(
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
          await tx.query(
            `
            INSERT INTO execution_output (
              execution_id, execution_action_id, source, content, observed_at
            ) VALUES ($1, NULL, $2, $3, now())
            `,
            [input.executionId, chunk.source, chunk.content],
          );
        }
      }

      await tx.query(
        `UPDATE execution SET next_pass_at = now() WHERE execution_id = $1`,
        [input.executionId],
      );

      if (flipped && this.jobQueue) {
        const occurred = newObs.lastAttemptAt ?? new Date();
        await this.jobQueue.enqueueEvent(tx, {
          eventId: generateUuidV7(occurred.getTime()),
          eventType: 'execution.reachability_changed',
          executionId: execution.id,
          ownerId: execution.ownerId,
          dtId: execution.dtId,
          status: execution.status,
          reachability: {
            isReachable: newObs.isReachable,
            lastObservedAt: newObs.lastObservedAt
              ? newObs.lastObservedAt.toISOString()
              : null,
            unreachableSince: newObs.unreachableSince
              ? newObs.unreachableSince.toISOString()
              : null,
            lastAttemptAt: occurred.toISOString(),
          },
          occurredAt: occurred.toISOString(),
        });
      }

      return {
        accepted: true,
        reachabilityFlippedTo: flipped ? input.isReachable : undefined,
        execution,
        observation: newObs,
      };
    });
  }

  async finishAction(input: FinishActionInput): Promise<void> {
    await runExecutionTx(this.pool, async (tx) => {
      const parentRes = await tx.query<ExecutionRow>(
        `
        SELECT ex.*
        FROM execution ex
        JOIN execution_action act ON act.execution_id = ex.execution_id
        WHERE act.execution_action_id = $1
        FOR UPDATE OF ex
        `,
        [input.actionId],
      );
      if (!parentRes.rows[0]) return;
      const execution = mapExecutionRow(parentRes.rows[0]);

      const actRes = await tx.query<ExecutionActionRow>(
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
      if (!actRes.rows[0]) return;

      if (input.output && input.output.content) {
        await tx.query(
          `
          INSERT INTO execution_output (
            execution_id, execution_action_id, source, content, observed_at
          ) VALUES ($1, $2, $3, $4, now())
          `,
          [
            execution.id,
            input.actionId,
            input.output.source,
            input.output.content,
          ],
        );
      }

      if (input.releasedResourceIds && input.releasedResourceIds.length > 0) {
        await tx.query(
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
      await tx.query(
        `UPDATE execution SET next_pass_at = now() WHERE execution_id = $1`,
        [execution.id],
      );

      if (updated.kind === 'save' && this.jobQueue) {
        const finishedIso =
          updated.finishedAt?.toISOString() ?? new Date().toISOString();
        await this.jobQueue.enqueueEvent(tx, {
          eventId: generateUuidV7(),
          eventType: 'execution.save_updated',
          executionId: execution.id,
          ownerId: execution.ownerId,
          dtId: execution.dtId,
          status: execution.status,
          save: {
            actionId: updated.id,
            status: updated.status,
            exitCode: updated.exitCode,
            failureReason: updated.failureReason,
            startedAt: updated.startedAt
              ? updated.startedAt.toISOString()
              : null,
            finishedAt: finishedIso,
          },
          occurredAt: finishedIso,
        });
      }
    });
  }

  async interruptAction(actionId: string): Promise<void> {
    await this.finishAction({
      actionId,
      status: 'interrupted',
      failureReason: 'interrupted',
      failureDetail: 'Worker interrupted before completing action',
    });
  }
}

import type { ReadScopeFilter } from '../../src/auth/index.js';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import {
  type ClaimedAction,
  type Decision,
  deriveReleaseState,
  type DueObservation,
  type ExecutionActionKind,
  type ExecutionActionRecord,
  type ExecutionDetailsDto,
  type ExecutionMeta,
  type ExecutionObservationRecord,
  type ExecutionOutputEntry,
  type ExecutionRecord,
  type ExecutionResourceRecord,
  type ExecutionSummaryDto,
  type ExecutionView,
  type FinishActionInput,
  type IExecutionFactRecorder,
  type IExecutionRepository,
  type IExecutionTx,
  type InsertExecutionInput,
  type ObservationSnapshot,
  type OutputQueryOptions,
  type SaveObservationInput,
  type SaveObservationResult,
  type StartActionClaim,
  toExecutionDetailsDto,
  toExecutionSummaryDto,
} from '../../src/executions/index.js';
import type { IJobQueue } from '../../src/executions/index.js';
import type { ExecutionDomainEvent } from '../../src/mqtt/index.js';
import type { ResourceKind } from '../../src/provider-adapters/index.js';

export default class InMemoryExecutionRepository
  implements IExecutionRepository, IExecutionFactRecorder
{
  private nowMs = Date.parse('2026-12-04T12:00:00.000Z');
  private executions = new Map<string, ExecutionRecord>();
  private actions = new Map<string, ExecutionActionRecord>();
  private resources = new Map<string, ExecutionResourceRecord>();
  private observations = new Map<string, ExecutionObservationRecord>();
  private outputs: ExecutionOutputEntry[] = [];
  private nextOutputId = 1;
  private jobQueue?: IJobQueue;

  setNow(date: Date | number): void {
    this.nowMs = typeof date === 'number' ? date : date.getTime();
  }

  advanceMs(ms: number): Date {
    this.nowMs += ms;
    return new Date(this.nowMs);
  }

  setJobQueue(jobQueue: IJobQueue): void {
    this.jobQueue = jobQueue;
  }

  getExecution(id: string): ExecutionRecord | undefined {
    return this.executions.get(id);
  }

  getObservation(id: string): ExecutionObservationRecord | undefined {
    return this.observations.get(id);
  }

  getActions(executionId: string): ExecutionActionRecord[] {
    return [...this.actions.values()]
      .filter((a) => a.executionId === executionId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  getResources(executionId: string): ExecutionResourceRecord[] {
    return [...this.resources.values()]
      .filter((r) => r.executionId === executionId)
      .sort((a, b) => a.allocatedAt.getTime() - b.allocatedAt.getTime());
  }

  async withTransaction<T>(fn: (tx: IExecutionTx) => Promise<T>): Promise<T> {
    const fakeTx: IExecutionTx = {
      query: async () => ({ rows: [], rowCount: 0 }),
      executeSql: async () => ({ rows: [] }),
    };
    return fn(fakeTx);
  }

  async insertExecutionStarting(
    _tx: IExecutionTx,
    input: InsertExecutionInput,
  ): Promise<ExecutionRecord> {
    const now = new Date(this.nowMs);
    const record: ExecutionRecord = {
      id: input.id,
      dtId: input.dtId,
      dtVersion: input.dtVersion,
      ownerType: input.ownerType,
      ownerId: input.ownerId,
      dtConfig: input.dtConfig,
      computeProviderId: input.computeProviderId,
      computeProviderKind: input.computeProviderKind,
      computeProviderSnapshot: input.computeProviderSnapshot,
      status: 'starting',
      startedRunningAt: null,
      outcomeReason: null,
      outcomeDetail: null,
      exitCode: null,
      outcomeAt: null,
      terminateRequestedAt: null,
      stopReason: null,
      stopDetail: null,
      releaseAbandonedAt: null,
      grantRevokeEnqueuedAt: null,
      nextPassAt: new Date(this.nowMs + input.deferredWakeMs),
      createdAt: now,
      updatedAt: now,
    };
    this.executions.set(record.id, record);
    this.observations.set(record.id, {
      executionId: record.id,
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
    });
    return record;
  }

  async activateStartingExecution(
    tx: IExecutionTx,
    executionId: string,
    startingEvent?: ExecutionDomainEvent,
  ): Promise<ExecutionRecord> {
    const current = this.executions.get(executionId)!;
    const now = new Date(this.nowMs);
    const updated: ExecutionRecord = {
      ...current,
      nextPassAt: now,
      updatedAt: now,
    };
    this.executions.set(executionId, updated);
    if (startingEvent && this.jobQueue) {
      await this.jobQueue.enqueueEvent(tx, startingEvent);
    }
    return updated;
  }

  async deleteUnactivatedExecution(executionId: string): Promise<void> {
    this.executions.delete(executionId);
    this.observations.delete(executionId);
  }

  async findMeta(id: string): Promise<ExecutionMeta | undefined> {
    const ex = this.executions.get(id);
    return ex
      ? { id: ex.id, ownerType: ex.ownerType, ownerId: ex.ownerId }
      : undefined;
  }

  async findDetails(
    id: string,
    outputOpts: OutputQueryOptions = {},
  ): Promise<ExecutionDetailsDto | undefined> {
    const ex = this.executions.get(id);
    if (!ex) return undefined;
    const afterId = outputOpts.afterId ?? 0;
    const limit = outputOpts.limit ?? 500;
    const output = this.outputs
      .filter((o) => o.executionId === id && o.id > afterId)
      .slice(0, limit);
    return toExecutionDetailsDto(
      ex,
      this.getResources(id),
      this.getActions(id),
      this.observations.get(id)!,
      output,
    );
  }

  async list(filter: ReadScopeFilter): Promise<ExecutionSummaryDto[]> {
    return [...this.executions.values()]
      .filter((e) => e.ownerType === 'user' && e.ownerId === filter.userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((ex) =>
        toExecutionSummaryDto(
          ex,
          this.getResources(ex.id),
          this.getActions(ex.id),
          this.observations.get(ex.id)!,
        ),
      );
  }

  async lockView(
    _tx: IExecutionTx,
    executionId: string,
    _mode: 'for_update' | 'skip_locked',
  ): Promise<ExecutionView | undefined> {
    const execution = this.executions.get(executionId);
    if (!execution) return undefined;
    return {
      now: new Date(this.nowMs),
      execution,
      resources: this.getResources(executionId),
      actionRuns: this.getActions(executionId),
      observation: this.observations.get(executionId)!,
    };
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
    const now = new Date(this.nowMs);
    const id = view.execution.id;

    const effectiveStatus = decision.status ?? view.execution.status;
    for (const actionId of decision.abortActionIds) {
      const a = this.actions.get(actionId);
      if (a && a.status === 'pending') {
        const updated: ExecutionActionRecord = {
          ...a,
          status: 'aborted',
          finishedAt: a.finishedAt ?? now,
        };
        this.actions.set(actionId, updated);
        if (updated.kind === 'save' && this.jobQueue) {
          await this.jobQueue.enqueueEvent(tx, {
            eventId: generateUuidV7(now.getTime()),
            eventType: 'execution.save_updated',
            executionId: view.execution.id,
            ownerId: view.execution.ownerId,
            dtId: view.execution.dtId,
            status: effectiveStatus,
            save: {
              actionId: updated.id,
              status: updated.status,
              exitCode: updated.exitCode,
              failureReason: updated.failureReason,
              startedAt: updated.startedAt
                ? updated.startedAt.toISOString()
                : null,
              finishedAt: (updated.finishedAt ?? now).toISOString(),
            },
            occurredAt: (updated.finishedAt ?? now).toISOString(),
          });
        }
      }
    }
    for (const actionId of decision.markAbortRequestedActionIds) {
      const a = this.actions.get(actionId);
      if (a && a.status === 'running') {
        this.actions.set(actionId, {
          ...a,
          abortRequestedAt: a.abortRequestedAt ?? now,
        });
      }
    }
    for (const actionId of decision.interruptActionIds) {
      const a = this.actions.get(actionId);
      if (a && a.status === 'running') {
        const updated: ExecutionActionRecord = {
          ...a,
          status: 'interrupted',
          finishedAt: a.finishedAt ?? now,
        };
        this.actions.set(actionId, updated);
        if (updated.kind === 'save' && this.jobQueue) {
          await this.jobQueue.enqueueEvent(tx, {
            eventId: generateUuidV7(now.getTime()),
            eventType: 'execution.save_updated',
            executionId: view.execution.id,
            ownerId: view.execution.ownerId,
            dtId: view.execution.dtId,
            status: effectiveStatus,
            save: {
              actionId: updated.id,
              status: updated.status,
              exitCode: updated.exitCode,
              failureReason: updated.failureReason,
              startedAt: updated.startedAt
                ? updated.startedAt.toISOString()
                : null,
              finishedAt: (updated.finishedAt ?? now).toISOString(),
            },
            occurredAt: (updated.finishedAt ?? now).toISOString(),
          });
        }
      }
    }
    if (decision.abandonRelease) {
      for (const r of this.resources.values()) {
        if (r.executionId === id && !r.releasedAt && !r.abandonedAt) {
          this.resources.set(r.id, { ...r, abandonedAt: now });
        }
      }
    }
    if (decision.newAction) {
      const act: ExecutionActionRecord = {
        id: decision.newAction.id,
        executionId: id,
        kind: decision.newAction.kind,
        jobId: null,
        status: 'pending',
        resultPhase: null,
        platformHandle: null,
        attemptedMutation: false,
        exitCode: null,
        failureReason: null,
        failureDetail: null,
        createdAt: decision.newAction.createdAt,
        abortRequestedAt: null,
        cancelledAt: null,
        startedAt: null,
        finishedAt: null,
      };
      this.actions.set(act.id, act);
      const jobId = await resolveActionJobId(act.id, act.kind);
      if (jobId) {
        this.actions.set(act.id, { ...act, jobId });
      }
    }
    if (decision.observeAt !== undefined) {
      const obs = this.observations.get(id)!;
      this.observations.set(id, { ...obs, observeAt: decision.observeAt });
    }

    const cur = this.executions.get(id)!;
    this.executions.set(id, {
      ...cur,
      status: decision.status ?? cur.status,
      startedRunningAt: decision.startedRunningAt ?? cur.startedRunningAt,
      terminateRequestedAt:
        decision.terminateRequestedAt ?? cur.terminateRequestedAt,
      stopReason: decision.stopCause?.reason ?? cur.stopReason,
      stopDetail:
        decision.stopCause !== undefined
          ? decision.stopCause.detail
          : cur.stopDetail,
      outcomeReason: decision.outcome
        ? String(decision.outcome.reason)
        : cur.outcomeReason,
      outcomeDetail:
        decision.outcome !== undefined
          ? decision.outcome.detail
          : cur.outcomeDetail,
      exitCode:
        decision.outcome !== undefined
          ? decision.outcome.exitCode
          : cur.exitCode,
      outcomeAt: decision.outcome?.at ?? cur.outcomeAt,
      releaseAbandonedAt: decision.abandonRelease
        ? (cur.releaseAbandonedAt ?? now)
        : cur.releaseAbandonedAt,
      grantRevokeEnqueuedAt: decision.enqueueGrantRevoke
        ? (cur.grantRevokeEnqueuedAt ?? now)
        : cur.grantRevokeEnqueuedAt,
      nextPassAt:
        decision.nextPassAt !== undefined ? decision.nextPassAt : null,
      updatedAt: now,
    });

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
    const a = this.actions.get(actionId);
    if (a) {
      this.actions.set(actionId, {
        ...a,
        cancelledAt: a.cancelledAt ?? new Date(this.nowMs),
      });
    }
  }

  async markDue(executionId: string): Promise<void> {
    const ex = this.executions.get(executionId);
    if (!ex) return;
    const now = new Date(this.nowMs);
    this.executions.set(executionId, {
      ...ex,
      nextPassAt:
        ex.nextPassAt && ex.nextPassAt.getTime() < now.getTime()
          ? ex.nextPassAt
          : now,
    });
  }

  async listDue(limit: number): Promise<string[]> {
    return [...this.executions.values()]
      .filter((e) => e.nextPassAt && e.nextPassAt.getTime() <= this.nowMs)
      .slice(0, limit)
      .map((e) => e.id);
  }

  async takeDueObservations(limit: number): Promise<DueObservation[]> {
    const due: DueObservation[] = [];
    for (const obs of this.observations.values()) {
      if (obs.observeAt && obs.observeAt.getTime() <= this.nowMs) {
        const ex = this.executions.get(obs.executionId);
        if (ex) {
          this.observations.set(obs.executionId, { ...obs, observeAt: null });
          due.push({
            executionId: ex.id,
            computeProviderId: ex.computeProviderId,
          });
          if (due.length >= limit) break;
        }
      }
    }
    if (this.jobQueue) {
      await this.withTransaction(async (tx) => {
        for (const item of due) {
          await this.jobQueue!.enqueueObservation(
            tx,
            item.executionId,
            item.computeProviderId,
          );
        }
      });
    }
    return due;
  }

  async hasActiveOrUnsettledForProvider(providerId: string): Promise<boolean> {
    return [...this.executions.values()].some((e) => {
      if (e.computeProviderId !== providerId) return false;
      if (
        e.status === 'starting' ||
        e.status === 'running' ||
        e.status === 'terminating'
      ) {
        return true;
      }
      if (e.grantRevokeEnqueuedAt === null) return true;
      return (
        deriveReleaseState(
          e,
          this.getResources(e.id),
          this.getActions(e.id),
        ) === 'pending'
      );
    });
  }

  async exists(executionId: string): Promise<boolean> {
    return this.executions.has(executionId);
  }

  // ---- FactRecorder ----

  async getObservationContext(executionId: string): Promise<
    | {
        readonly startTs: Date;
        readonly snapshot: ObservationSnapshot;
      }
    | undefined
  > {
    const execution = this.executions.get(executionId);
    if (!execution) return undefined;
    const obs = this.observations.get(executionId)!;
    const runs = this.getActions(executionId);
    const lastObsAt = obs.lastObservedAt?.getTime() ?? -1;
    const unconfirmed = runs
      .filter(
        (a) =>
          (a.kind === 'save' || a.kind === 'terminate') &&
          a.platformHandle &&
          ['timed_out', 'interrupted', 'aborted', 'unreachable'].includes(
            a.status,
          ) &&
          lastObsAt <= (a.finishedAt?.getTime() ?? 0),
      )
      .map((a) => a.platformHandle as string);
    return {
      startTs: new Date(this.nowMs),
      snapshot: {
        execution,
        resources: this.getResources(executionId),
        observation: obs,
        unconfirmedScriptHandles: [
          ...new Set([...obs.activeLifecycleScriptHandles, ...unconfirmed]),
        ],
      },
    };
  }

  async startAction(actionId: string): Promise<StartActionClaim> {
    const action = this.actions.get(actionId);
    if (!action || action.status !== 'pending' || action.abortRequestedAt) {
      return { claimed: false };
    }
    const now = new Date(this.nowMs);
    const claimedAction: ExecutionActionRecord = {
      ...action,
      status: 'running',
      startedAt: now,
    };
    this.actions.set(actionId, claimedAction);
    const execution = this.executions.get(action.executionId)!;
    if (claimedAction.kind === 'save' && this.jobQueue) {
      await this.withTransaction((tx) =>
        this.jobQueue!.enqueueEvent(tx, {
          eventId: generateUuidV7(now.getTime()),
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
            startedAt: now.toISOString(),
            finishedAt: null,
          },
          occurredAt: now.toISOString(),
        }),
      );
    }
    const provRuns = this.getActions(execution.id).filter(
      (a) => a.kind === 'provision',
    );
    const claimed: ClaimedAction = {
      action: claimedAction,
      execution,
      resources: this.getResources(execution.id),
      priorAttemptedMutation: provRuns.some((p) => p.attemptedMutation),
      firstAttemptAt: provRuns[0]?.createdAt ?? execution.createdAt,
      priorProvisionSucceeded: provRuns.some((p) => p.status === 'succeeded'),
    };
    return {
      claimed: true,
      ...claimed,
    };
  }

  async isAbortRequested(actionId: string): Promise<boolean> {
    return this.actions.get(actionId)?.abortRequestedAt !== null;
  }

  async markAttemptedMutation(actionId: string): Promise<void> {
    const a = this.actions.get(actionId);
    if (a && a.status === 'running') {
      this.actions.set(actionId, { ...a, attemptedMutation: true });
    }
  }

  async recordResource(
    actionId: string,
    executionId: string,
    kind: ResourceKind,
    platformHandle: string,
  ): Promise<void> {
    const a = this.actions.get(actionId);
    if (!a || a.status !== 'running') return;
    const rec: ExecutionResourceRecord = {
      id: generateUuidV7(this.nowMs),
      executionId,
      executionActionId: actionId,
      resourceKind: kind,
      platformHandle,
      allocatedAt: new Date(this.nowMs),
      releaseRequestedAt: null,
      releasedAt: null,
      abandonedAt: null,
    };
    this.resources.set(rec.id, rec);
  }

  async recordScriptHandle(
    actionId: string,
    platformHandle: string,
  ): Promise<void> {
    const a = this.actions.get(actionId);
    if (a && a.status === 'running') {
      this.actions.set(actionId, { ...a, platformHandle });
    }
  }

  async markReleaseRequested(
    actionId: string,
    resourceIds: readonly string[],
  ): Promise<void> {
    const a = this.actions.get(actionId);
    if (!a || a.status !== 'running') return;
    const now = new Date(this.nowMs);
    for (const rid of resourceIds) {
      const r = this.resources.get(rid);
      if (r) {
        this.resources.set(rid, {
          ...r,
          releaseRequestedAt: r.releaseRequestedAt ?? now,
        });
      }
    }
  }

  async saveObservation(
    input: SaveObservationInput,
  ): Promise<SaveObservationResult> {
    const execution = this.executions.get(input.executionId)!;
    const prevObs = this.observations.get(input.executionId)!;
    if (
      prevObs.lastAttemptAt &&
      input.startTs.getTime() <= prevObs.lastAttemptAt.getTime()
    ) {
      return { accepted: false, execution, observation: prevObs };
    }
    const now = new Date(this.nowMs);
    const flipped = prevObs.isReachable !== input.isReachable;
    const nextObs: ExecutionObservationRecord = input.isReachable
      ? {
          ...prevObs,
          lastAttemptAt: now,
          isReachable: true,
          unreachableSince: null,
          failureReason: null,
          lastObservedAt: now,
          observedStatus: input.observedStatus ?? prevObs.observedStatus,
          executeStartedAt: input.executeStartedAt ?? prevObs.executeStartedAt,
          exitCode: input.exitCode ?? null,
          endReason: input.endReason ?? null,
          platformDetail: input.platformDetail ?? null,
          activeLifecycleScriptHandles:
            input.activeLifecycleScriptHandles ?? [],
          logCursor:
            input.logCursor !== undefined ? input.logCursor : prevObs.logCursor,
        }
      : {
          ...prevObs,
          lastAttemptAt: now,
          isReachable: false,
          unreachableSince: prevObs.unreachableSince ?? now,
          failureReason: input.failureReason ?? 'unreachable',
          platformDetail: input.platformDetail ?? prevObs.platformDetail,
        };
    this.observations.set(input.executionId, nextObs);
    if (input.isReachable && input.outputChunks) {
      for (const c of input.outputChunks) {
        if (!c.content) continue;
        this.outputs.push({
          id: this.nextOutputId++,
          executionId: input.executionId,
          executionActionId: null,
          source: c.source,
          content: c.content,
          observedAt: now.toISOString(),
        });
      }
    }
    this.executions.set(execution.id, { ...execution, nextPassAt: now });
    if (flipped && this.jobQueue) {
      await this.withTransaction((tx) =>
        this.jobQueue!.enqueueEvent(tx, {
          eventId: generateUuidV7(now.getTime()),
          eventType: 'execution.reachability_changed',
          executionId: execution.id,
          ownerId: execution.ownerId,
          dtId: execution.dtId,
          status: execution.status,
          reachability: {
            isReachable: nextObs.isReachable,
            lastObservedAt: nextObs.lastObservedAt
              ? nextObs.lastObservedAt.toISOString()
              : null,
            unreachableSince: nextObs.unreachableSince
              ? nextObs.unreachableSince.toISOString()
              : null,
            lastAttemptAt: now.toISOString(),
          },
          occurredAt: now.toISOString(),
        }),
      );
    }
    return {
      accepted: true,
      reachabilityFlippedTo: flipped ? input.isReachable : undefined,
      execution,
      observation: nextObs,
    };
  }

  async finishAction(input: FinishActionInput): Promise<void> {
    const a = this.actions.get(input.actionId);
    if (!a || (a.status !== 'pending' && a.status !== 'running')) return;
    const now = new Date(this.nowMs);
    const updated: ExecutionActionRecord = {
      ...a,
      status: input.status,
      resultPhase: input.resultPhase ?? null,
      exitCode: input.exitCode ?? null,
      failureReason: input.failureReason ?? null,
      failureDetail: input.failureDetail ?? null,
      finishedAt: now,
    };
    this.actions.set(updated.id, updated);
    if (input.output && input.output.content) {
      this.outputs.push({
        id: this.nextOutputId++,
        executionId: updated.executionId,
        executionActionId: updated.id,
        source: input.output.source,
        content: input.output.content,
        observedAt: now.toISOString(),
      });
    }
    if (input.releasedResourceIds) {
      for (const rid of input.releasedResourceIds) {
        const r = this.resources.get(rid);
        if (r && r.executionId === updated.executionId) {
          this.resources.set(rid, { ...r, releasedAt: r.releasedAt ?? now });
        }
      }
    }
    const ex = this.executions.get(updated.executionId)!;
    this.executions.set(ex.id, { ...ex, nextPassAt: now });
    if (updated.kind === 'save' && this.jobQueue) {
      await this.withTransaction((tx) =>
        this.jobQueue!.enqueueEvent(tx, {
          eventId: generateUuidV7(now.getTime()),
          eventType: 'execution.save_updated',
          executionId: ex.id,
          ownerId: ex.ownerId,
          dtId: ex.dtId,
          status: ex.status,
          save: {
            actionId: updated.id,
            status: updated.status,
            exitCode: updated.exitCode,
            failureReason: updated.failureReason,
            startedAt: updated.startedAt
              ? updated.startedAt.toISOString()
              : null,
            finishedAt: now.toISOString(),
          },
          occurredAt: now.toISOString(),
        }),
      );
    }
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

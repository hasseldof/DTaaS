import type { ReadScopeFilter } from '../../src/auth/index.js';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import {
  type ApplyDecisionResult,
  type ClaimedAction,
  createDefaultObservation,
  deriveReleaseState,
  type DueObservation,
  type ExecutionActionRecord,
  type ExecutionDetails,
  type ExecutionMeta,
  type ExecutionObservationRecord,
  type ExecutionOutputEntry,
  type ExecutionRecord,
  type ExecutionResourceRecord,
  type ExecutionSnapshot,
  type ExecutionView,
  findUnconfirmedScriptHandles,
  type FinishActionInput,
  type FinishActionResult,
  type IExecutionOutbox,
  type IExecutionReadRepository,
  type IExecutionTransaction,
  type IExecutionUnitOfWork,
  type InsertExecutionInput,
  type ObservationContext,
  type OutputQueryOptions,
  type ReconciliationPlan,
  type SaveObservationInput,
  type SaveObservationResult,
  type ScheduledActionSpec,
  type StartActionClaim,
} from '../../src/executions/index.js';
import type { IExecutionAggregateTx } from '../../src/executions/interfaces/execution-unit-of-work.interface.js';
import type { ResourceKind } from '../../src/provider-adapters/index.js';
import type InMemoryJobQueue from './in-memory-job.queue.js';

interface ExecutionStoreSnapshot {
  readonly executions: Map<string, ExecutionRecord>;
  readonly actions: Map<string, ExecutionActionRecord>;
  readonly resources: Map<string, ExecutionResourceRecord>;
  readonly observations: Map<string, ExecutionObservationRecord>;
  readonly outputs: ExecutionOutputEntry[];
  readonly nextOutputId: number;
}

export default class InMemoryExecutionRepository
  implements IExecutionReadRepository, IExecutionAggregateTx
{
  private nowMs = Date.parse('2026-12-04T12:00:00.000Z');
  private executions = new Map<string, ExecutionRecord>();
  private actions = new Map<string, ExecutionActionRecord>();
  private resources = new Map<string, ExecutionResourceRecord>();
  private observations = new Map<string, ExecutionObservationRecord>();
  private outputs: ExecutionOutputEntry[] = [];
  private nextOutputId = 1;

  setNow(date: Date | number): void {
    this.nowMs = typeof date === 'number' ? date : date.getTime();
  }

  advanceMs(ms: number): Date {
    this.nowMs += ms;
    return new Date(this.nowMs);
  }

  snapshot(): ExecutionStoreSnapshot {
    return {
      executions: new Map(
        [...this.executions.entries()].map(([k, v]) => [k, { ...v }]),
      ),
      actions: new Map(
        [...this.actions.entries()].map(([k, v]) => [k, { ...v }]),
      ),
      resources: new Map(
        [...this.resources.entries()].map(([k, v]) => [k, { ...v }]),
      ),
      observations: new Map(
        [...this.observations.entries()].map(([k, v]) => [k, { ...v }]),
      ),
      outputs: [...this.outputs],
      nextOutputId: this.nextOutputId,
    };
  }

  restore(snap: ExecutionStoreSnapshot): void {
    this.executions = snap.executions;
    this.actions = snap.actions;
    this.resources = snap.resources;
    this.observations = snap.observations;
    this.outputs = snap.outputs;
    this.nextOutputId = snap.nextOutputId;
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

  async createStarting(input: InsertExecutionInput): Promise<ExecutionRecord> {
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
    this.observations.set(record.id, createDefaultObservation(record.id));
    return record;
  }

  async activateStarting(executionId: string): Promise<ExecutionRecord> {
    const current = this.executions.get(executionId)!;
    const now = new Date(this.nowMs);
    const updated: ExecutionRecord = {
      ...current,
      nextPassAt: now,
      updatedAt: now,
    };
    this.executions.set(executionId, updated);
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
  ): Promise<ExecutionDetails | undefined> {
    const execution = this.executions.get(id);
    if (!execution) return undefined;
    const afterId = outputOpts.afterId ?? 0;
    const limit = outputOpts.limit ?? 500;
    const output = this.outputs
      .filter((o) => o.executionId === id && o.id > afterId)
      .slice(0, limit);
    return {
      execution,
      resources: this.getResources(id),
      actionRuns: this.getActions(id),
      observation: this.observations.get(id)!,
      output,
    };
  }

  async list(filter: ReadScopeFilter): Promise<ExecutionSnapshot[]> {
    return [...this.executions.values()]
      .filter((e) => e.ownerType === 'user' && e.ownerId === filter.userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((execution) => ({
        execution,
        resources: this.getResources(execution.id),
        actionRuns: this.getActions(execution.id),
        observation: this.observations.get(execution.id)!,
      }));
  }

  async loadForCommand(
    executionId: string,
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

  async tryLoadForReconciliation(
    executionId: string,
  ): Promise<ExecutionView | undefined> {
    return this.loadForCommand(executionId);
  }

  async applyDecision(
    view: ExecutionView,
    plan: ReconciliationPlan,
    scheduledAction: ScheduledActionSpec | null,
  ): Promise<ApplyDecisionResult> {
    const now = new Date(this.nowMs);
    const id = view.execution.id;
    const updatedSaveActions: ExecutionActionRecord[] = [];

    for (const actionId of plan.abortActionIds) {
      const a = this.actions.get(actionId);
      if (a && a.status === 'pending') {
        const updated: ExecutionActionRecord = {
          ...a,
          status: 'aborted',
          finishedAt: a.finishedAt ?? now,
        };
        this.actions.set(actionId, updated);
        if (updated.kind === 'save') {
          updatedSaveActions.push(updated);
        }
      }
    }
    for (const actionId of plan.markAbortRequestedActionIds) {
      const a = this.actions.get(actionId);
      if (a && a.status === 'running') {
        this.actions.set(actionId, {
          ...a,
          abortRequestedAt: a.abortRequestedAt ?? now,
        });
      }
    }
    for (const actionId of plan.cancelActionIds) {
      const a = this.actions.get(actionId);
      if (a) {
        this.actions.set(actionId, {
          ...a,
          cancelledAt: a.cancelledAt ?? now,
        });
      }
    }
    for (const actionId of plan.interruptActionIds) {
      const a = this.actions.get(actionId);
      if (a && a.status === 'running') {
        const updated: ExecutionActionRecord = {
          ...a,
          status: 'interrupted',
          finishedAt: a.finishedAt ?? now,
        };
        this.actions.set(actionId, updated);
        if (updated.kind === 'save') {
          updatedSaveActions.push(updated);
        }
      }
    }
    if (plan.abandonRelease) {
      for (const r of this.resources.values()) {
        if (r.executionId === id && !r.releasedAt && !r.abandonedAt) {
          this.resources.set(r.id, { ...r, abandonedAt: now });
        }
      }
    }
    if (scheduledAction) {
      const act: ExecutionActionRecord = {
        id: scheduledAction.id,
        executionId: id,
        kind: scheduledAction.kind,
        status: 'pending',
        resultPhase: null,
        platformHandle: null,
        attemptedMutation: false,
        exitCode: null,
        failureReason: null,
        failureDetail: null,
        createdAt: scheduledAction.createdAt,
        abortRequestedAt: null,
        cancelledAt: null,
        startedAt: null,
        finishedAt: null,
      };
      this.actions.set(act.id, act);
    }
    if (plan.observeAt !== undefined) {
      const obs = this.observations.get(id)!;
      this.observations.set(id, { ...obs, observeAt: plan.observeAt });
    }

    const cur = this.executions.get(id)!;
    this.executions.set(id, {
      ...cur,
      status: plan.status ?? cur.status,
      startedRunningAt: plan.startedRunningAt ?? cur.startedRunningAt,
      terminateRequestedAt:
        plan.terminateRequestedAt ?? cur.terminateRequestedAt,
      stopReason: plan.stopCause?.reason ?? cur.stopReason,
      stopDetail:
        plan.stopCause !== undefined ? plan.stopCause.detail : cur.stopDetail,
      outcomeReason: plan.outcome
        ? String(plan.outcome.reason)
        : cur.outcomeReason,
      outcomeDetail:
        plan.outcome !== undefined ? plan.outcome.detail : cur.outcomeDetail,
      exitCode:
        plan.outcome !== undefined ? plan.outcome.exitCode : cur.exitCode,
      outcomeAt: plan.outcome?.at ?? cur.outcomeAt,
      releaseAbandonedAt: plan.abandonRelease
        ? (cur.releaseAbandonedAt ?? now)
        : cur.releaseAbandonedAt,
      grantRevokeEnqueuedAt: plan.enqueueGrantRevoke
        ? (cur.grantRevokeEnqueuedAt ?? now)
        : cur.grantRevokeEnqueuedAt,
      nextPassAt: plan.nextPassAt !== undefined ? plan.nextPassAt : null,
      updatedAt: now,
    });

    return { updatedSaveActions };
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

  async claimDueObservations(limit: number): Promise<DueObservation[]> {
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

  async getObservationContext(
    executionId: string,
  ): Promise<ObservationContext | undefined> {
    const execution = this.executions.get(executionId);
    if (!execution) return undefined;
    const obs = this.observations.get(executionId)!;
    const runs = this.getActions(executionId);
    return {
      startTs: new Date(this.nowMs),
      snapshot: {
        execution,
        resources: this.getResources(executionId),
        observation: obs,
        unconfirmedScriptHandles: findUnconfirmedScriptHandles(runs, obs),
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
    const provRuns = this.getActions(execution.id).filter(
      (a) => a.kind === 'provision',
    );
    const claimed: ClaimedAction = {
      claimed: true,
      action: claimedAction,
      execution,
      resources: this.getResources(execution.id),
      priorAttemptedMutation: provRuns.some((p) => p.attemptedMutation),
      firstAttemptAt: provRuns[0]?.createdAt ?? execution.createdAt,
      priorProvisionSucceeded: provRuns.some((p) => p.status === 'succeeded'),
    };
    return claimed;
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
    return {
      accepted: true,
      reachabilityFlippedTo: flipped ? input.isReachable : undefined,
      execution,
      observation: nextObs,
    };
  }

  async finishAction(
    input: FinishActionInput,
  ): Promise<FinishActionResult | undefined> {
    const a = this.actions.get(input.actionId);
    if (!a || (a.status !== 'pending' && a.status !== 'running')) {
      return undefined;
    }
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
    return { execution: ex, action: updated };
  }

  async interruptAction(
    actionId: string,
  ): Promise<FinishActionResult | undefined> {
    return this.finishAction({
      actionId,
      status: 'interrupted',
      failureReason: 'interrupted',
      failureDetail: 'Worker interrupted before completing action',
    });
  }
}

const NOOP_TEST_OUTBOX: IExecutionOutbox = {
  enqueueAction: async () => undefined,
  enqueueObservation: async () => undefined,
  cancelAction: async () => undefined,
  enqueueEvent: async () => undefined,
  enqueueGrantRevoke: async () => undefined,
};

export class InMemoryExecutionUnitOfWork implements IExecutionUnitOfWork {
  constructor(
    private readonly repo: InMemoryExecutionRepository,
    private readonly outbox?: InMemoryJobQueue | IExecutionOutbox,
  ) {}

  async run<T>(work: (tx: IExecutionTransaction) => Promise<T>): Promise<T> {
    const storeSnap = this.repo.snapshot();
    const outboxSnap =
      this.outbox && 'snapshot' in this.outbox
        ? this.outbox.snapshot()
        : undefined;
    try {
      return await work({
        executions: this.repo,
        outbox: this.outbox ?? NOOP_TEST_OUTBOX,
      });
    } catch (error: unknown) {
      this.repo.restore(storeSnap);
      if (outboxSnap && this.outbox && 'restore' in this.outbox) {
        this.outbox.restore(outboxSnap);
      }
      throw error;
    }
  }
}

import type {
  ExecutionActionKind,
  ExecutionActionRecord,
  ExecutionCommand,
  ExecutionReconciliationConfig,
  ExecutionView,
  ReconciliationCommandResult,
  ReconciliationPlan,
  StatusTransition,
} from '../executions.types.js';
import {
  type CleanupDecisionDelta,
  computeCleanupFlags,
  computeNextObserveAt,
  reconcileEnded,
  reconcileTerminating,
} from './execution-cleanup.js';
import {
  assertLegalStatusTransition,
  deriveObservedOutcome,
  deriveReleaseState,
  type ExecutionOutcomeUpdate,
  type ExecutionStatus,
  hasActiveLifecycleScript,
  hasFreshObservation,
  resolveEffectiveMaxRuntimeSec,
} from './execution-lifecycle.js';

interface ReconciliationFacts {
  readonly view: ExecutionView;
  readonly cfg: ExecutionReconciliationConfig;
  readonly now: Date;
  readonly nowMs: number;
  readonly isFreshFacts: boolean;
  readonly isScriptBusy: boolean;
  readonly anyMutated: boolean;
  readonly anyStopSucceeded: boolean;
  readonly startDeadlineMs: number;
  readonly effectiveMaxRuntimeSec: number | null;
}

interface ReconciliationAccumulator {
  readonly status: ExecutionStatus;
  readonly statusChanged?: ExecutionStatus;
  readonly startedRunningAt: Date | null;
  readonly startedRunningAtUpdate?: Date;
  readonly terminateRequestedAt: Date | null;
  readonly terminateRequestedAtUpdate?: Date;
  readonly stopReason: string | null;
  readonly stopDetail: string | null;
  readonly stopCause?: {
    readonly reason: string;
    readonly detail: string | null;
  };
  readonly outcome?: ExecutionOutcomeUpdate;
  readonly releaseAbandonedAt: Date | null;
  readonly abandonRelease: boolean;
  readonly grantRevokeEnqueuedAt: Date | null;
  readonly enqueueGrantRevoke: boolean;
  readonly activeAction: ExecutionActionRecord | undefined;
  readonly nextActionKind?: ExecutionActionKind;
  readonly retryBackoffAt: Date | null;
  readonly abortActionIds: readonly string[];
  readonly cancelActionIds: readonly string[];
  readonly interruptActionIds: readonly string[];
  readonly markAbortRequestedActionIds: readonly string[];
  readonly observeAt?: Date | null;
  readonly statusTransitions: readonly StatusTransition[];
  readonly commandResult?: ReconciliationCommandResult;
}

function appendUnique(
  list: readonly string[],
  item: string,
): readonly string[] {
  return list.includes(item) ? list : [...list, item];
}

function recordStatusTransition(
  acc: ReconciliationAccumulator,
  nextStatus: ExecutionStatus,
  at: Date,
  outcome: ExecutionOutcomeUpdate | null,
  options?: { readonly clearObserve?: boolean },
): ReconciliationAccumulator {
  assertLegalStatusTransition(acc.status, nextStatus);
  return {
    ...acc,
    status: nextStatus,
    statusChanged: nextStatus,
    outcome: outcome !== null ? outcome : acc.outcome,
    observeAt: options?.clearObserve ? null : acc.observeAt,
    statusTransitions: [
      ...acc.statusTransitions,
      { from: acc.status, to: nextStatus, at, outcome },
    ],
  };
}

function beginTermination(
  acc: ReconciliationAccumulator,
  stopReason: string,
  stopDetail: string | null,
  at: Date,
): ReconciliationAccumulator {
  return recordStatusTransition(
    {
      ...acc,
      stopReason,
      stopDetail,
      stopCause: { reason: stopReason, detail: stopDetail },
    },
    'terminating',
    at,
    null,
  );
}

function abortAction(
  acc: ReconciliationAccumulator,
  action: ExecutionActionRecord,
): ReconciliationAccumulator {
  if (action.status === 'pending') {
    return {
      ...acc,
      activeAction:
        acc.activeAction?.id === action.id ? undefined : acc.activeAction,
      abortActionIds: appendUnique(acc.abortActionIds, action.id),
      cancelActionIds:
        action.cancelledAt === null
          ? appendUnique(acc.cancelActionIds, action.id)
          : acc.cancelActionIds,
    };
  }
  if (action.status === 'running') {
    return {
      ...acc,
      markAbortRequestedActionIds: !action.abortRequestedAt
        ? appendUnique(acc.markAbortRequestedActionIds, action.id)
        : acc.markAbortRequestedActionIds,
      cancelActionIds:
        action.cancelledAt === null
          ? appendUnique(acc.cancelActionIds, action.id)
          : acc.cancelActionIds,
    };
  }
  return acc;
}

function applyCleanupDelta(
  acc: ReconciliationAccumulator,
  delta: CleanupDecisionDelta,
  now: Date,
): ReconciliationAccumulator {
  let next: ReconciliationAccumulator = {
    ...acc,
    nextActionKind: delta.nextActionKind ?? acc.nextActionKind,
    retryBackoffAt: delta.retryBackoffAt ?? acc.retryBackoffAt,
    observeAt: delta.observeAt !== undefined ? delta.observeAt : acc.observeAt,
    enqueueGrantRevoke: acc.enqueueGrantRevoke || delta.enqueueGrantRevoke,
    grantRevokeEnqueuedAt:
      delta.enqueueGrantRevoke && acc.grantRevokeEnqueuedAt === null
        ? now
        : acc.grantRevokeEnqueuedAt,
  };
  if (delta.transition) {
    next = recordStatusTransition(
      next,
      delta.transition.to,
      delta.transition.outcome.at,
      delta.transition.outcome,
      { clearObserve: delta.transition.clearObserve },
    );
  }
  return next;
}

function computeReleaseSettled(
  acc: ReconciliationAccumulator,
  view: ExecutionView,
): boolean {
  const releaseState = acc.releaseAbandonedAt
    ? 'abandoned'
    : deriveReleaseState(view.execution, view.resources, view.actionRuns);
  return releaseState !== 'pending';
}

function runTerminatingPhase(
  acc: ReconciliationAccumulator,
  facts: ReconciliationFacts,
): ReconciliationAccumulator {
  const releaseSettled = computeReleaseSettled(acc, facts.view);
  const flags = computeCleanupFlags(
    facts.view,
    {
      status: acc.status,
      activeAction: acc.activeAction,
      anyMutated: facts.anyMutated,
      anyStopSucceeded: facts.anyStopSucceeded,
      isFreshFacts: facts.isFreshFacts,
    },
    releaseSettled,
  );
  const delta = reconcileTerminating(
    facts.view,
    facts.cfg,
    {
      status: acc.status,
      startedRunningAt: acc.startedRunningAt,
      terminateRequestedAt: acc.terminateRequestedAt,
      stopReason: acc.stopReason,
      stopDetail: acc.stopDetail,
      releaseAbandonedAt: acc.releaseAbandonedAt,
      grantRevokeEnqueuedAt: acc.grantRevokeEnqueuedAt,
      activeAction: acc.activeAction,
      nextActionKind: acc.nextActionKind,
      isFreshFacts: facts.isFreshFacts,
      isScriptBusy: facts.isScriptBusy,
      anyMutated: facts.anyMutated,
      anyStopSucceeded: facts.anyStopSucceeded,
    },
    flags,
  );
  return applyCleanupDelta(acc, delta, facts.now);
}

function runEndedPhase(
  acc: ReconciliationAccumulator,
  facts: ReconciliationFacts,
): ReconciliationAccumulator {
  const releaseSettled = computeReleaseSettled(acc, facts.view);
  const flags = computeCleanupFlags(
    facts.view,
    {
      status: acc.status,
      activeAction: acc.activeAction,
      anyMutated: facts.anyMutated,
      anyStopSucceeded: facts.anyStopSucceeded,
      isFreshFacts: facts.isFreshFacts,
    },
    releaseSettled,
  );
  const delta = reconcileEnded(
    facts.view,
    facts.cfg,
    {
      status: acc.status,
      startedRunningAt: acc.startedRunningAt,
      terminateRequestedAt: acc.terminateRequestedAt,
      stopReason: acc.stopReason,
      stopDetail: acc.stopDetail,
      releaseAbandonedAt: acc.releaseAbandonedAt,
      grantRevokeEnqueuedAt: acc.grantRevokeEnqueuedAt,
      activeAction: acc.activeAction,
      nextActionKind: acc.nextActionKind,
      isFreshFacts: facts.isFreshFacts,
      isScriptBusy: facts.isScriptBusy,
      anyMutated: facts.anyMutated,
      anyStopSucceeded: facts.anyStopSucceeded,
    },
    flags,
  );
  return applyCleanupDelta(acc, delta, facts.now);
}

function applyTerminateCommand(
  acc: ReconciliationAccumulator,
  now: Date,
): { readonly accepted: boolean; readonly state: ReconciliationAccumulator } {
  if (acc.status !== 'starting' && acc.status !== 'running') {
    return {
      accepted: false,
      state: {
        ...acc,
        commandResult: {
          accepted: false,
          reason: 'invalid_status',
          message: `Execution cannot be terminated in status "${acc.status}"`,
        },
      },
    };
  }

  let next = recordStatusTransition(
    {
      ...acc,
      terminateRequestedAt: now,
      terminateRequestedAtUpdate: now,
    },
    'terminating',
    now,
    null,
  );

  const active = next.activeAction;
  if (
    active &&
    (active.kind === 'provision' ||
      (active.kind === 'save' && active.status === 'pending'))
  ) {
    next = abortAction(next, active);
  }

  return {
    accepted: true,
    state: {
      ...next,
      commandResult: {
        accepted: true,
        kind: 'terminate',
        status: 'terminating',
      },
    },
  };
}

function evaluateSupervisionAndPermanentFailures(
  acc: ReconciliationAccumulator,
  facts: ReconciliationFacts,
): ReconciliationAccumulator {
  let next = acc;
  const { view, cfg, now, nowMs } = facts;

  const active = next.activeAction;
  if (active && active.status === 'running' && active.abortRequestedAt) {
    if (!active.cancelledAt) {
      next = {
        ...next,
        cancelActionIds: appendUnique(next.cancelActionIds, active.id),
      };
    } else if (
      nowMs >=
      active.cancelledAt.getTime() + cfg.abortGraceSec * 1000
    ) {
      next = {
        ...next,
        interruptActionIds: appendUnique(next.interruptActionIds, active.id),
        activeAction: undefined,
      };
    }
  }

  const credUnavailableAction = view.actionRuns.find(
    (a) => a.failureReason === 'compute_provider_credential_unavailable',
  );
  const credUnavailableObs =
    view.observation.lastAttemptAt !== null &&
    !view.observation.isReachable &&
    view.observation.failureReason ===
      'compute_provider_credential_unavailable';

  if (
    next.releaseAbandonedAt === null &&
    (credUnavailableAction !== undefined || credUnavailableObs)
  ) {
    next = {
      ...next,
      abandonRelease: true,
      releaseAbandonedAt: now,
    };
    if (
      next.status === 'starting' ||
      next.status === 'running' ||
      next.status === 'terminating'
    ) {
      next = recordStatusTransition(
        next,
        'failed',
        now,
        {
          reason: 'compute_provider_credential_unavailable',
          detail:
            credUnavailableAction?.failureDetail ??
            view.observation.platformDetail ??
            'Compute provider credential became unavailable',
          exitCode: null,
          at: now,
        },
        { clearObserve: true },
      );
    }
  }

  const permStopOrReleaseFail = view.actionRuns.find(
    (a) => (a.kind === 'stop' || a.kind === 'release') && a.status === 'failed',
  );
  if (next.releaseAbandonedAt === null && permStopOrReleaseFail) {
    next = {
      ...next,
      abandonRelease: true,
      releaseAbandonedAt: now,
    };
    if (next.status === 'terminating') {
      next = recordStatusTransition(
        next,
        'failed',
        now,
        {
          reason: 'release_abandoned',
          detail:
            permStopOrReleaseFail.failureDetail ??
            permStopOrReleaseFail.failureReason ??
            'Provider refused stop or release cleanup',
          exitCode: null,
          at: now,
        },
        { clearObserve: true },
      );
    }
  }

  return next;
}

function normalizeProvisionFailureReason(
  action: ExecutionActionRecord,
): string {
  if (action.status === 'timed_out' || action.failureReason === 'timed_out') {
    return 'start_timed_out';
  }
  if (
    action.status === 'interrupted' ||
    action.failureReason === 'interrupted'
  ) {
    return 'start_failed';
  }
  return action.failureReason ?? 'start_failed';
}

function applySaveCommand(
  acc: ReconciliationAccumulator,
  facts: ReconciliationFacts,
): ReconciliationAccumulator {
  if (acc.status !== 'running') {
    return {
      ...acc,
      commandResult: {
        accepted: false,
        reason: 'invalid_status',
        message: `Execution cannot be saved in status "${acc.status}"`,
      },
    };
  }
  if (!facts.cfg.supportsLifecycleScripts) {
    return {
      ...acc,
      commandResult: {
        accepted: false,
        reason: 'lifecycle_scripts_unsupported',
        message: 'Compute provider does not support save lifecycle scripts',
      },
    };
  }
  if (!facts.view.execution.dtConfig.manifest.lifecycle.save?.length) {
    return {
      ...acc,
      commandResult: {
        accepted: false,
        reason: 'save_command_not_configured',
        message: 'DT configuration does not define a save lifecycle command',
      },
    };
  }
  if (acc.activeAction !== undefined || facts.isScriptBusy) {
    return {
      ...acc,
      commandResult: {
        accepted: false,
        reason: 'action_in_progress',
        message:
          'Execution already has an active action or unconfirmed lifecycle script',
      },
    };
  }
  return {
    ...acc,
    nextActionKind: 'save',
    commandResult: { accepted: true, kind: 'save' },
  };
}

function reconcileRunning(
  acc: ReconciliationAccumulator,
  facts: ReconciliationFacts,
  command?: ExecutionCommand,
): ReconciliationAccumulator {
  const { view, cfg, now, nowMs, isFreshFacts, effectiveMaxRuntimeSec } = facts;
  const maxRuntimeMs =
    effectiveMaxRuntimeSec !== null && acc.startedRunningAt
      ? acc.startedRunningAt.getTime() + effectiveMaxRuntimeSec * 1000
      : null;

  if (maxRuntimeMs !== null && nowMs >= maxRuntimeMs) {
    let next = beginTermination(
      acc,
      'platform_time_limit',
      `Execution exceeded max runtime limit (${effectiveMaxRuntimeSec}s)`,
      now,
    );
    if (
      next.activeAction?.kind === 'save' &&
      next.activeAction.status === 'pending'
    ) {
      next = abortAction(next, next.activeAction);
    }
    return runTerminatingPhase(next, facts);
  }

  const obs = view.observation;
  if (
    isFreshFacts &&
    obs.isReachable &&
    (obs.observedStatus === 'ended' || obs.observedStatus === 'gone')
  ) {
    const derived = deriveObservedOutcome(
      view.execution.dtConfig.manifest.mode,
      obs,
      now,
    );
    const next = recordStatusTransition(
      acc,
      derived.status,
      now,
      derived.outcome,
    );
    return runEndedPhase(next, facts);
  }

  const scheduledObserve =
    acc.observeAt === undefined
      ? computeNextObserveAt(view, cfg, now)
      : undefined;
  let next: ReconciliationAccumulator =
    scheduledObserve !== undefined
      ? { ...acc, observeAt: scheduledObserve }
      : acc;

  if (command?.kind === 'save') {
    next = applySaveCommand(next, facts);
  }
  return next;
}

function reconcileFastEndDuringStart(
  acc: ReconciliationAccumulator,
  facts: ReconciliationFacts,
): ReconciliationAccumulator {
  const { view, now } = facts;
  const obs = view.observation;

  if (obs.executeStartedAt) {
    const execAt = obs.executeStartedAt;
    const runningState = recordStatusTransition(
      {
        ...acc,
        startedRunningAt: execAt,
        startedRunningAtUpdate: execAt,
      },
      'running',
      execAt,
      null,
    );
    const derived = deriveObservedOutcome(
      view.execution.dtConfig.manifest.mode,
      obs,
      now,
    );
    const endedState = recordStatusTransition(
      runningState,
      derived.status,
      now,
      derived.outcome,
    );
    return runEndedPhase(endedState, facts);
  }

  const defaultFailReason =
    obs.observedStatus === 'gone' ? 'environment_gone' : 'start_failed';
  const failedState = recordStatusTransition(acc, 'failed', now, {
    reason: obs.endReason ?? defaultFailReason,
    detail:
      obs.platformDetail ??
      (obs.observedStatus === 'gone'
        ? 'Execution environment disappeared before execute stage started'
        : 'Pipeline ended before execute stage started'),
    exitCode: obs.exitCode,
    at: now,
  });
  return runEndedPhase(failedState, facts);
}

function reconcileStarting(
  acc: ReconciliationAccumulator,
  facts: ReconciliationFacts,
  command?: ExecutionCommand,
): ReconciliationAccumulator {
  const { view, cfg, now, nowMs, isFreshFacts, anyMutated, startDeadlineMs } =
    facts;
  const provisions = view.actionRuns.filter((a) => a.kind === 'provision');
  const lastProv = provisions.at(-1);

  if (nowMs >= startDeadlineMs) {
    const provisionRunning =
      acc.activeAction?.kind === 'provision' &&
      acc.activeAction.status === 'running';
    if (!anyMutated && !provisionRunning) {
      let next = acc;
      if (next.activeAction?.kind === 'provision') {
        next = abortAction(next, next.activeAction);
      }
      next = recordStatusTransition(
        next,
        'failed',
        now,
        {
          reason: 'start_timed_out',
          detail:
            'Execution exceeded start deadline before allocating resources',
          exitCode: null,
          at: now,
        },
        { clearObserve: true },
      );
      return runEndedPhase(next, facts);
    }

    let next = beginTermination(
      acc,
      'start_timed_out',
      'Execution exceeded start deadline during provisioning',
      now,
    );
    if (next.activeAction?.kind === 'provision') {
      next = abortAction(next, next.activeAction);
    }
    return runTerminatingPhase(next, facts);
  }

  if (acc.activeAction || acc.nextActionKind) {
    return acc;
  }
  if (!lastProv) {
    return { ...acc, nextActionKind: 'provision' };
  }

  if (lastProv.status === 'succeeded') {
    if (lastProv.resultPhase === 'running') {
      const next = recordStatusTransition(
        {
          ...acc,
          startedRunningAt: now,
          startedRunningAtUpdate: now,
          observeAt: now,
        },
        'running',
        now,
        null,
      );
      return reconcileRunning(next, facts, command);
    }
    if (!isFreshFacts) {
      return { ...acc, observeAt: now };
    }
    if (!view.observation.isReachable) {
      return { ...acc, observeAt: computeNextObserveAt(view, cfg, now) };
    }
    if (view.observation.observedStatus === 'running') {
      const runAt = view.observation.executeStartedAt ?? now;
      const next = recordStatusTransition(
        {
          ...acc,
          startedRunningAt: runAt,
          startedRunningAtUpdate: runAt,
          observeAt: computeNextObserveAt(view, cfg, now),
        },
        'running',
        now,
        null,
      );
      return reconcileRunning(next, facts, command);
    }
    if (
      view.observation.observedStatus === 'ended' ||
      view.observation.observedStatus === 'gone'
    ) {
      return reconcileFastEndDuringStart(acc, facts);
    }
    return { ...acc, observeAt: computeNextObserveAt(view, cfg, now) };
  }

  if (
    lastProv.status === 'interrupted' &&
    provisions.length < cfg.maxProvisionAttempts
  ) {
    return { ...acc, nextActionKind: 'provision' };
  }

  if (lastProv.status === 'unreachable') {
    if (isFreshFacts && view.observation.isReachable) {
      return { ...acc, nextActionKind: 'provision' };
    }
    return { ...acc, observeAt: computeNextObserveAt(view, cfg, now) };
  }

  const failReason = normalizeProvisionFailureReason(lastProv);
  const failDetail =
    lastProv.failureDetail ?? 'Provisioning failed permanently';
  if (!anyMutated) {
    const failedState = recordStatusTransition(
      acc,
      'failed',
      now,
      {
        reason: failReason,
        detail: failDetail,
        exitCode: lastProv.exitCode,
        at: now,
      },
      { clearObserve: true },
    );
    return runEndedPhase(failedState, facts);
  }
  const terminatingState = beginTermination(acc, failReason, failDetail, now);
  return runTerminatingPhase(terminatingState, facts);
}

function computeNextPassAt(
  acc: ReconciliationAccumulator,
  facts: ReconciliationFacts,
): Date | null {
  const wakeCandidates: number[] = [];
  if (acc.status === 'starting') {
    wakeCandidates.push(facts.startDeadlineMs);
  }
  if (
    acc.status === 'running' &&
    facts.effectiveMaxRuntimeSec !== null &&
    acc.startedRunningAt
  ) {
    wakeCandidates.push(
      acc.startedRunningAt.getTime() + facts.effectiveMaxRuntimeSec * 1000,
    );
  }
  if (acc.retryBackoffAt) {
    wakeCandidates.push(acc.retryBackoffAt.getTime());
  }

  const active = acc.activeAction;
  const abortingNow =
    active !== undefined &&
    active.status === 'running' &&
    (active.abortRequestedAt !== null ||
      acc.markAbortRequestedActionIds.includes(active.id));
  if (abortingNow && active) {
    const cancelledAtMs =
      active.cancelledAt?.getTime() ??
      (acc.cancelActionIds.includes(active.id) ? facts.nowMs : null);
    wakeCandidates.push(
      cancelledAtMs !== null
        ? cancelledAtMs + facts.cfg.abortGraceSec * 1000
        : facts.nowMs,
    );
  }

  return wakeCandidates.length > 0
    ? new Date(Math.min(...wakeCandidates))
    : null;
}

function toReconciliationPlan(
  acc: ReconciliationAccumulator,
  nextPassAt?: Date | null,
): ReconciliationPlan {
  return {
    status: acc.statusChanged,
    startedRunningAt: acc.startedRunningAtUpdate,
    terminateRequestedAt: acc.terminateRequestedAtUpdate,
    stopCause: acc.stopCause,
    outcome: acc.outcome,
    nextActionKind: acc.nextActionKind,
    abortActionIds: acc.abortActionIds,
    cancelActionIds: acc.cancelActionIds,
    interruptActionIds: acc.interruptActionIds,
    markAbortRequestedActionIds: acc.markAbortRequestedActionIds,
    abandonRelease: acc.abandonRelease,
    enqueueGrantRevoke: acc.enqueueGrantRevoke,
    observeAt: acc.observeAt,
    nextPassAt,
    statusTransitions: acc.statusTransitions,
    commandResult: acc.commandResult,
  };
}

export function reconcileExecution(
  view: ExecutionView,
  cfg: ExecutionReconciliationConfig,
  command?: ExecutionCommand,
): ReconciliationPlan {
  const now = view.now;
  const activeBefore = view.actionRuns.find(
    (a) => a.status === 'pending' || a.status === 'running',
  );
  const isFreshFacts = hasFreshObservation(view);
  const facts: ReconciliationFacts = {
    view,
    cfg,
    now,
    nowMs: now.getTime(),
    isFreshFacts,
    isScriptBusy: hasActiveLifecycleScript(view, isFreshFacts),
    anyMutated: view.actionRuns.some(
      (a) => a.kind === 'provision' && a.attemptedMutation,
    ),
    anyStopSucceeded: view.actionRuns.some(
      (a) => a.kind === 'stop' && a.status === 'succeeded',
    ),
    startDeadlineMs:
      view.execution.createdAt.getTime() + cfg.startDeadlineSec * 1000,
    effectiveMaxRuntimeSec: resolveEffectiveMaxRuntimeSec(view),
  };

  let acc: ReconciliationAccumulator = {
    status: view.execution.status,
    startedRunningAt: view.execution.startedRunningAt,
    terminateRequestedAt: view.execution.terminateRequestedAt,
    stopReason: view.execution.stopReason,
    stopDetail: view.execution.stopDetail,
    releaseAbandonedAt: view.execution.releaseAbandonedAt,
    abandonRelease: false,
    grantRevokeEnqueuedAt: view.execution.grantRevokeEnqueuedAt,
    enqueueGrantRevoke: false,
    activeAction: activeBefore,
    retryBackoffAt: null,
    abortActionIds: [],
    cancelActionIds: [],
    interruptActionIds: [],
    markAbortRequestedActionIds: [],
    statusTransitions: [],
  };

  if (command?.kind === 'terminate') {
    const terminated = applyTerminateCommand(acc, now);
    if (!terminated.accepted) {
      return toReconciliationPlan(terminated.state);
    }
    acc = terminated.state;
  }

  acc = evaluateSupervisionAndPermanentFailures(acc, facts);

  switch (acc.status) {
    case 'starting':
      acc = reconcileStarting(acc, facts, command);
      break;
    case 'running':
      acc = reconcileRunning(acc, facts, command);
      break;
    case 'terminating':
      acc = runTerminatingPhase(acc, facts);
      break;
    case 'completed':
    case 'failed':
    case 'terminated':
      acc = runEndedPhase(acc, facts);
      break;
  }

  if (command?.kind === 'save' && acc.commandResult === undefined) {
    acc = applySaveCommand(acc, facts);
  }

  return toReconciliationPlan(acc, computeNextPassAt(acc, facts));
}

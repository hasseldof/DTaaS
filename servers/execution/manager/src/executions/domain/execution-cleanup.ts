import type {
  ExecutionActionKind,
  ExecutionActionRecord,
  ExecutionReconciliationConfig,
  ExecutionView,
} from '../executions.types.js';
import type {
  ExecutionOutcomeUpdate,
  ExecutionStatus,
} from './execution-lifecycle.js';

const TERMINATE_ATTEMPTED_STATUSES: ReadonlySet<string> = new Set([
  'succeeded',
  'failed',
  'timed_out',
  'aborted',
]);

export interface CleanupFlags {
  readonly isStopRequired: boolean;
  readonly isDrainPending: boolean;
  readonly releaseSettled: boolean;
}

export interface CleanupStateSnapshot {
  readonly status: ExecutionStatus;
  readonly startedRunningAt: Date | null;
  readonly terminateRequestedAt: Date | null;
  readonly stopReason: string | null;
  readonly stopDetail: string | null;
  readonly releaseAbandonedAt: Date | null;
  readonly grantRevokeEnqueuedAt: Date | null;
  readonly activeAction: ExecutionActionRecord | undefined;
  readonly nextActionKind: ExecutionActionKind | undefined;
  readonly isFreshFacts: boolean;
  readonly isScriptBusy: boolean;
  readonly anyMutated: boolean;
  readonly anyStopSucceeded: boolean;
}

export interface CleanupDecisionDelta {
  readonly nextActionKind?: ExecutionActionKind;
  readonly retryBackoffAt?: Date;
  readonly observeAt?: Date | null;
  readonly transition?: {
    readonly to: ExecutionStatus;
    readonly outcome: ExecutionOutcomeUpdate;
    readonly clearObserve: boolean;
  };
  readonly enqueueGrantRevoke: boolean;
}

export function computeCleanupFlags(
  view: ExecutionView,
  state: Pick<
    CleanupStateSnapshot,
    | 'status'
    | 'activeAction'
    | 'anyMutated'
    | 'anyStopSucceeded'
    | 'isFreshFacts'
  >,
  releaseSettled: boolean,
): CleanupFlags {
  const inCleanupState =
    state.status === 'terminating' ||
    state.status === 'completed' ||
    state.status === 'failed';
  const alreadyObservedEnded =
    state.isFreshFacts &&
    view.observation.isReachable &&
    (view.observation.observedStatus === 'ended' ||
      view.observation.observedStatus === 'gone');

  const isStopRequired =
    inCleanupState &&
    !state.activeAction &&
    state.anyMutated &&
    !state.anyStopSucceeded &&
    !alreadyObservedEnded;

  const isDrainPending =
    inCleanupState &&
    !state.activeAction &&
    state.anyMutated &&
    !isStopRequired &&
    !releaseSettled &&
    !state.isFreshFacts;

  return { isStopRequired, isDrainPending, releaseSettled };
}

export function computeRetryBackoffAt(
  actionRuns: readonly ExecutionActionRecord[],
  kind: 'stop' | 'release',
  scheduleSec: readonly number[],
  nowMs: number,
): Date | null {
  const attempts = actionRuns.filter((a) => a.kind === kind);
  const last = attempts.at(-1);
  if (!last || last.status === 'succeeded' || !last.finishedAt) return null;
  const idx = Math.min(attempts.length - 1, scheduleSec.length - 1);
  const waitMs = (scheduleSec[idx] ?? 5) * 1000;
  const readyMs = last.finishedAt.getTime() + waitMs;
  return readyMs > nowMs ? new Date(readyMs) : null;
}

export function computeNextObserveAt(
  view: ExecutionView,
  cfg: Pick<ExecutionReconciliationConfig, 'observeIntervalSec'>,
  now: Date,
): Date | undefined {
  const baseMs = view.observation.lastAttemptAt
    ? view.observation.lastAttemptAt.getTime() + cfg.observeIntervalSec * 1000
    : now.getTime();
  const target = new Date(Math.max(now.getTime(), baseMs));
  if (
    !view.observation.observeAt ||
    view.observation.observeAt.getTime() > target.getTime()
  ) {
    return target;
  }
  return undefined;
}

export function buildTerminateOutcomeDetail(
  view: ExecutionView,
): string | null {
  const term = [...view.actionRuns]
    .reverse()
    .find((a) => a.kind === 'terminate');
  const notes: string[] = [];
  if (term && term.status !== 'succeeded') {
    notes.push(
      `Terminate lifecycle script ${term.status}: ${term.failureDetail ?? term.failureReason ?? 'exit non-zero'}`,
    );
  }
  if (
    view.observation.observedStatus === 'gone' &&
    view.observation.platformDetail
  ) {
    notes.push(view.observation.platformDetail);
  }
  return notes.length > 0 ? notes.join('; ') : null;
}

function selectCleanupAction(
  view: ExecutionView,
  cfg: ExecutionReconciliationConfig,
  flags: CleanupFlags,
): Pick<
  CleanupDecisionDelta,
  'nextActionKind' | 'retryBackoffAt' | 'observeAt'
> | null {
  const now = view.now;
  const nowMs = now.getTime();

  if (flags.isStopRequired) {
    const wait = computeRetryBackoffAt(
      view.actionRuns,
      'stop',
      cfg.retryBackoffSec,
      nowMs,
    );
    return wait ? { retryBackoffAt: wait } : { nextActionKind: 'stop' };
  }
  if (flags.isDrainPending) {
    return { observeAt: now };
  }
  if (!flags.releaseSettled) {
    const wait = computeRetryBackoffAt(
      view.actionRuns,
      'release',
      cfg.retryBackoffSec,
      nowMs,
    );
    return wait ? { retryBackoffAt: wait } : { nextActionKind: 'release' };
  }
  return null;
}

export function reconcileTerminating(
  view: ExecutionView,
  cfg: ExecutionReconciliationConfig,
  state: CleanupStateSnapshot,
  flags: CleanupFlags,
): CleanupDecisionDelta {
  if (state.activeAction || state.nextActionKind) {
    return { enqueueGrantRevoke: false };
  }

  const now = view.now;
  if (!view.observation.isReachable) {
    return {
      observeAt: computeNextObserveAt(view, cfg, now),
      enqueueGrantRevoke: false,
    };
  }

  const userRequested = state.terminateRequestedAt !== null;
  const canRunTerminateScript =
    userRequested &&
    state.startedRunningAt !== null &&
    cfg.supportsLifecycleScripts &&
    Boolean(view.execution.dtConfig.manifest.lifecycle.terminate?.length) &&
    !view.actionRuns.some(
      (a) =>
        a.kind === 'terminate' && TERMINATE_ATTEMPTED_STATUSES.has(a.status),
    );

  if (canRunTerminateScript && !state.isFreshFacts && !state.anyStopSucceeded) {
    return { observeAt: now, enqueueGrantRevoke: false };
  }
  if (
    canRunTerminateScript &&
    view.observation.observedStatus === 'running' &&
    !state.isScriptBusy
  ) {
    return { nextActionKind: 'terminate', enqueueGrantRevoke: false };
  }

  const cleanupAction = selectCleanupAction(view, cfg, flags);
  if (cleanupAction) {
    return { ...cleanupAction, enqueueGrantRevoke: false };
  }
  if (state.releaseAbandonedAt !== null) {
    return { enqueueGrantRevoke: false };
  }

  const finalStatus: ExecutionStatus = userRequested ? 'terminated' : 'failed';
  const outcome: ExecutionOutcomeUpdate = userRequested
    ? {
        reason: 'terminated_on_request',
        detail: buildTerminateOutcomeDetail(view),
        exitCode: null,
        at: now,
      }
    : {
        reason: state.stopReason ?? 'platform_error',
        detail: state.stopDetail,
        exitCode: null,
        at: now,
      };

  return {
    transition: { to: finalStatus, outcome, clearObserve: true },
    enqueueGrantRevoke: state.grantRevokeEnqueuedAt === null,
  };
}

export function reconcileEnded(
  view: ExecutionView,
  cfg: ExecutionReconciliationConfig,
  state: CleanupStateSnapshot,
  flags: CleanupFlags,
): CleanupDecisionDelta {
  const enqueueGrantRevoke =
    flags.releaseSettled && state.grantRevokeEnqueuedAt === null;

  if (
    !state.activeAction &&
    !state.nextActionKind &&
    !state.releaseAbandonedAt
  ) {
    const cleanupIncomplete =
      flags.isStopRequired || flags.isDrainPending || !flags.releaseSettled;
    if (!view.observation.isReachable && cleanupIncomplete) {
      return {
        observeAt: computeNextObserveAt(view, cfg, view.now),
        enqueueGrantRevoke,
      };
    }
    const cleanupAction = selectCleanupAction(view, cfg, flags);
    if (cleanupAction) {
      return { ...cleanupAction, enqueueGrantRevoke };
    }
  }

  return { enqueueGrantRevoke };
}

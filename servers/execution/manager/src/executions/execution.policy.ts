import { generateUuidV7 } from '../common/utils/uuidv7.js';
import type {
  ExecutionDomainEvent,
  ExecutionEventStatus,
} from '../mqtt/index.js';
import {
  deriveReleaseState,
  type Decision,
  type ExecutionActionKind,
  type ExecutionActionRecord,
  type ExecutionCommand,
  type ExecutionOutcomeUpdate,
  type ExecutionPolicyConfig,
  type ExecutionStatus,
  type ExecutionView,
  type NewActionSpec,
} from './executions.types.js';

const TERMINATE_ATTEMPTED_STATUSES = new Set([
  'succeeded',
  'failed',
  'timed_out',
  'aborted',
]);
const UNCONFIRMED_SCRIPT_STATUSES = new Set([
  'timed_out',
  'interrupted',
  'aborted',
  'unreachable',
]);

interface MutableDecision {
  status?: ExecutionStatus;
  startedRunningAt?: Date;
  terminateRequestedAt?: Date;
  stopCause?: { reason: string; detail: string | null };
  outcome?: ExecutionOutcomeUpdate;
  newAction?: NewActionSpec;
  abortActionIds: string[];
  cancelJobIds: string[];
  interruptActionIds: string[];
  markAbortRequestedActionIds: string[];
  abandonRelease: boolean;
  enqueueGrantRevoke: boolean;
  observeAt?: Date | null;
  nextPassAt?: Date | null;
  events: ExecutionDomainEvent[];
  reply?: Decision['reply'];
}

interface PolicyState {
  readonly view: ExecutionView;
  readonly cfg: ExecutionPolicyConfig;
  readonly now: Date;
  readonly nowMs: number;
  readonly out: MutableDecision;
  readonly isFreshFacts: boolean;
  readonly isScriptBusy: boolean;
  readonly anyMutated: boolean;
  readonly anyStopSucceeded: boolean;
  readonly startDeadlineMs: number;
  effectiveStatus: ExecutionStatus;
  effectiveStartedRunningAt: Date | null;
  effectiveTerminateRequestedAt: Date | null;
  effectiveStopReason: string | null;
  effectiveStopDetail: string | null;
  effectiveAbandonedAt: Date | null;
  effectiveGrantEnqueuedAt: Date | null;
  effectiveActive: ExecutionActionRecord | undefined;
  retryBackoffAt: Date | null;
  enqueueAction(kind: ExecutionActionKind): string;
  abortAction(action: ExecutionActionRecord): void;
}

function makeStatusEvent(
  view: ExecutionView,
  previousStatus: ExecutionStatus | null,
  nextStatus: ExecutionEventStatus,
  occurredAt: Date,
  outcome: ExecutionOutcomeUpdate | null,
): ExecutionDomainEvent {
  return {
    eventId: generateUuidV7(occurredAt.getTime()),
    eventType: 'execution.status_changed',
    executionId: view.execution.id,
    ownerId: view.execution.ownerId,
    dtId: view.execution.dtId,
    status: nextStatus,
    previousStatus,
    outcome: outcome
      ? {
          reason: String(outcome.reason),
          detail: outcome.detail,
          exitCode: outcome.exitCode,
          at: outcome.at.toISOString(),
        }
      : null,
    occurredAt: occurredAt.toISOString(),
  };
}

function computeFreshFacts(view: ExecutionView): boolean {
  if (!view.observation.lastObservedAt) return false;
  let maxEndedMs = -1;
  for (const a of view.actionRuns) {
    if (a.kind !== 'release' && a.finishedAt) {
      maxEndedMs = Math.max(maxEndedMs, a.finishedAt.getTime());
    }
  }
  return (
    maxEndedMs === -1 || view.observation.lastObservedAt.getTime() > maxEndedMs
  );
}

function computeScriptBusy(
  view: ExecutionView,
  isFreshFacts: boolean,
): boolean {
  const obsAt = view.observation.lastObservedAt?.getTime() ?? -1;
  const activeHandles = new Set(view.observation.activeLifecycleScriptHandles);

  for (const a of view.actionRuns) {
    if (
      (a.kind === 'save' || a.kind === 'terminate') &&
      a.platformHandle &&
      UNCONFIRMED_SCRIPT_STATUSES.has(a.status)
    ) {
      const finishedMs = a.finishedAt?.getTime() ?? 0;
      if (obsAt <= finishedMs || activeHandles.has(a.platformHandle)) {
        return true;
      }
    }
  }
  return isFreshFacts && activeHandles.size > 0;
}

function getBackoffNextAt(
  actionRuns: readonly ExecutionActionRecord[],
  kind: 'stop' | 'release',
  scheduleSec: readonly number[],
  nowMs: number,
): Date | null {
  const attempts = actionRuns.filter((a) => a.kind === kind);
  const last = attempts.at(-1);
  if (!last || last.status === 'succeeded' || !last.finishedAt) return null;
  if (attempts.length === 0) return null;
  const idx = Math.min(attempts.length - 1, scheduleSec.length - 1);
  const waitMs = (scheduleSec[idx] ?? 5) * 1000;
  const readyMs = last.finishedAt.getTime() + waitMs;
  return readyMs > nowMs ? new Date(readyMs) : null;
}

function buildTerminateOutcomeDetail(view: ExecutionView): string | null {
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

function scheduleNextObserve(
  view: ExecutionView,
  cfg: ExecutionPolicyConfig,
  now: Date,
  out: MutableDecision,
): void {
  const baseMs = view.observation.lastAttemptAt
    ? view.observation.lastAttemptAt.getTime() + cfg.observeIntervalSec * 1000
    : now.getTime();
  const target = new Date(Math.max(now.getTime(), baseMs));
  if (
    !view.observation.observeAt ||
    view.observation.observeAt.getTime() > target.getTime()
  ) {
    out.observeAt = target;
  }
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

function applyAbortAndGraceSupervision(state: PolicyState): void {
  const active = state.effectiveActive;
  if (!active || active.status !== 'running' || !active.abortRequestedAt) {
    return;
  }
  if (!active.cancelledAt) {
    if (active.jobId && !state.out.cancelJobIds.includes(active.jobId)) {
      state.out.cancelJobIds.push(active.jobId);
    }
  } else if (
    state.nowMs >=
    active.cancelledAt.getTime() + state.cfg.abortGraceSec * 1000
  ) {
    state.out.interruptActionIds.push(active.id);
    state.effectiveActive = undefined;
  }
}

function applyPermanentFailures(state: PolicyState): void {
  const { view, now, out } = state;
  const credUnavailableAction = view.actionRuns.find(
    (a) => a.failureReason === 'compute_provider_credential_unavailable',
  );
  const credUnavailableObs =
    view.observation.lastAttemptAt !== null &&
    !view.observation.isReachable &&
    view.observation.failureReason ===
      'compute_provider_credential_unavailable';

  if (
    state.effectiveAbandonedAt === null &&
    (credUnavailableAction !== undefined || credUnavailableObs)
  ) {
    out.abandonRelease = true;
    state.effectiveAbandonedAt = now;
    if (
      state.effectiveStatus === 'starting' ||
      state.effectiveStatus === 'running' ||
      state.effectiveStatus === 'terminating'
    ) {
      const outcome: ExecutionOutcomeUpdate = {
        reason: 'compute_provider_credential_unavailable',
        detail:
          credUnavailableAction?.failureDetail ??
          view.observation.platformDetail ??
          'Compute provider credential became unavailable',
        exitCode: null,
        at: now,
      };
      out.events.push(
        makeStatusEvent(view, state.effectiveStatus, 'failed', now, outcome),
      );
      state.effectiveStatus = 'failed';
      out.status = 'failed';
      out.outcome = outcome;
      out.observeAt = null;
    }
  }

  const permStopOrReleaseFail = view.actionRuns.find(
    (a) => (a.kind === 'stop' || a.kind === 'release') && a.status === 'failed',
  );
  if (state.effectiveAbandonedAt === null && permStopOrReleaseFail) {
    out.abandonRelease = true;
    state.effectiveAbandonedAt = now;
    if (state.effectiveStatus === 'terminating') {
      const outcome: ExecutionOutcomeUpdate = {
        reason: 'release_abandoned',
        detail:
          permStopOrReleaseFail.failureDetail ??
          permStopOrReleaseFail.failureReason ??
          'Provider refused stop or release cleanup',
        exitCode: null,
        at: now,
      };
      out.events.push(
        makeStatusEvent(view, 'terminating', 'failed', now, outcome),
      );
      state.effectiveStatus = 'failed';
      out.status = 'failed';
      out.outcome = outcome;
      out.observeAt = null;
    }
  }
}

function decideStarting(state: PolicyState): void {
  const { view, cfg, now, nowMs, out, isFreshFacts, anyMutated } = state;
  const provisions = view.actionRuns.filter((a) => a.kind === 'provision');
  const lastProv = provisions.at(-1);

  if (nowMs >= state.startDeadlineMs) {
    if (
      !anyMutated &&
      !(
        state.effectiveActive?.kind === 'provision' &&
        state.effectiveActive.status === 'running'
      )
    ) {
      if (state.effectiveActive?.kind === 'provision') {
        state.abortAction(state.effectiveActive);
        state.effectiveActive = undefined;
      }
      const outcome: ExecutionOutcomeUpdate = {
        reason: 'start_timed_out',
        detail: 'Execution exceeded start deadline before allocating resources',
        exitCode: null,
        at: now,
      };
      out.events.push(
        makeStatusEvent(view, 'starting', 'failed', now, outcome),
      );
      state.effectiveStatus = 'failed';
      out.status = 'failed';
      out.outcome = outcome;
      out.observeAt = null;
    } else {
      state.effectiveStatus = 'terminating';
      state.effectiveStopReason = 'start_timed_out';
      state.effectiveStopDetail =
        'Execution exceeded start deadline during provisioning';
      out.status = 'terminating';
      out.stopCause = {
        reason: state.effectiveStopReason,
        detail: state.effectiveStopDetail,
      };
      out.events.push(
        makeStatusEvent(view, 'starting', 'terminating', now, null),
      );
      if (state.effectiveActive?.kind === 'provision') {
        state.abortAction(state.effectiveActive);
      }
    }
    return;
  }

  if (state.effectiveActive || out.newAction) return;

  if (!lastProv) {
    state.enqueueAction('provision');
    return;
  }

  if (lastProv.status === 'succeeded') {
    if (lastProv.resultPhase === 'running') {
      state.effectiveStatus = 'running';
      state.effectiveStartedRunningAt = now;
      out.status = 'running';
      out.startedRunningAt = now;
      out.observeAt = now;
      out.events.push(makeStatusEvent(view, 'starting', 'running', now, null));
      return;
    }
    if (!isFreshFacts) {
      out.observeAt = now;
    } else if (!view.observation.isReachable) {
      scheduleNextObserve(view, cfg, now, out);
    } else if (view.observation.observedStatus === 'running') {
      const runAt = view.observation.executeStartedAt ?? now;
      state.effectiveStatus = 'running';
      state.effectiveStartedRunningAt = runAt;
      out.status = 'running';
      out.startedRunningAt = runAt;
      scheduleNextObserve(view, cfg, now, out);
      out.events.push(makeStatusEvent(view, 'starting', 'running', now, null));
    } else if (
      view.observation.observedStatus === 'ended' ||
      view.observation.observedStatus === 'gone'
    ) {
      if (view.observation.executeStartedAt) {
        const execAt = view.observation.executeStartedAt;
        state.effectiveStartedRunningAt = execAt;
        out.startedRunningAt = execAt;
        out.events.push(
          makeStatusEvent(view, 'starting', 'running', execAt, null),
        );
        const isCleanOneOff =
          view.execution.dtConfig.manifest.mode === 'one_off' &&
          view.observation.observedStatus === 'ended' &&
          view.observation.exitCode === 0;
        const finalStatus: ExecutionStatus = isCleanOneOff
          ? 'completed'
          : 'failed';
        const defaultFailReason =
          view.observation.observedStatus === 'gone'
            ? 'environment_gone'
            : 'exited_nonzero';
        const outcome: ExecutionOutcomeUpdate = {
          reason: isCleanOneOff
            ? 'exited'
            : (view.observation.endReason ?? defaultFailReason),
          detail: view.observation.platformDetail,
          exitCode: view.observation.exitCode,
          at: now,
        };
        state.effectiveStatus = finalStatus;
        out.status = finalStatus;
        out.outcome = outcome;
        out.events.push(
          makeStatusEvent(view, 'running', finalStatus, now, outcome),
        );
      } else {
        const defaultFailReason =
          view.observation.observedStatus === 'gone'
            ? 'environment_gone'
            : 'start_failed';
        const outcome: ExecutionOutcomeUpdate = {
          reason: view.observation.endReason ?? defaultFailReason,
          detail:
            view.observation.platformDetail ??
            (view.observation.observedStatus === 'gone'
              ? 'Execution environment disappeared before execute stage started'
              : 'Pipeline ended before execute stage started'),
          exitCode: view.observation.exitCode,
          at: now,
        };
        state.effectiveStatus = 'failed';
        out.status = 'failed';
        out.outcome = outcome;
        out.events.push(
          makeStatusEvent(view, 'starting', 'failed', now, outcome),
        );
      }
    } else {
      scheduleNextObserve(view, cfg, now, out);
    }
    return;
  }

  if (
    lastProv.status === 'interrupted' &&
    provisions.length < cfg.maxProvisionAttempts
  ) {
    state.enqueueAction('provision');
    return;
  }

  if (lastProv.status === 'unreachable') {
    if (isFreshFacts && view.observation.isReachable) {
      state.enqueueAction('provision');
    } else {
      scheduleNextObserve(view, cfg, now, out);
    }
    return;
  }

  const failReason = normalizeProvisionFailureReason(lastProv);
  const failDetail =
    lastProv.failureDetail ?? 'Provisioning failed permanently';
  if (!anyMutated) {
    const outcome: ExecutionOutcomeUpdate = {
      reason: failReason,
      detail: failDetail,
      exitCode: lastProv.exitCode,
      at: now,
    };
    state.effectiveStatus = 'failed';
    out.status = 'failed';
    out.outcome = outcome;
    out.observeAt = null;
    out.events.push(makeStatusEvent(view, 'starting', 'failed', now, outcome));
  } else {
    state.effectiveStatus = 'terminating';
    state.effectiveStopReason = failReason;
    state.effectiveStopDetail = failDetail;
    out.status = 'terminating';
    out.stopCause = {
      reason: state.effectiveStopReason,
      detail: state.effectiveStopDetail,
    };
    out.events.push(
      makeStatusEvent(view, 'starting', 'terminating', now, null),
    );
  }
}

function resolveEffectiveMaxRuntimeSec(view: ExecutionView): number | null {
  const dtCap = view.execution.dtConfig.infrastructure.timeouts.maxRuntimeSec;
  const providerCap = view.execution.computeProviderSnapshot.maxJobDurationSec;
  const bounds = [dtCap, providerCap].filter(
    (v): v is number => typeof v === 'number' && v > 0,
  );
  return bounds.length > 0 ? Math.min(...bounds) : null;
}

function decideRunning(
  state: PolicyState,
  effectiveMaxRuntimeSec: number | null,
  maxRuntimeMs: number | null,
): void {
  const { view, cfg, now, nowMs, out, isFreshFacts } = state;

  if (maxRuntimeMs !== null && nowMs >= maxRuntimeMs) {
    state.effectiveStatus = 'terminating';
    state.effectiveStopReason = 'platform_time_limit';
    state.effectiveStopDetail = `Execution exceeded max runtime limit (${effectiveMaxRuntimeSec}s)`;
    out.status = 'terminating';
    out.stopCause = {
      reason: state.effectiveStopReason,
      detail: state.effectiveStopDetail,
    };
    out.events.push(makeStatusEvent(view, 'running', 'terminating', now, null));
    if (
      state.effectiveActive?.kind === 'save' &&
      state.effectiveActive.status === 'pending'
    ) {
      state.abortAction(state.effectiveActive);
      state.effectiveActive = undefined;
    }
    return;
  }

  if (
    isFreshFacts &&
    view.observation.isReachable &&
    (view.observation.observedStatus === 'ended' ||
      view.observation.observedStatus === 'gone')
  ) {
    const isCleanOneOff =
      view.execution.dtConfig.manifest.mode === 'one_off' &&
      view.observation.observedStatus === 'ended' &&
      view.observation.exitCode === 0;
    const nextStatus: ExecutionStatus = isCleanOneOff ? 'completed' : 'failed';
    const defaultFailReason =
      view.observation.observedStatus === 'gone'
        ? 'environment_gone'
        : view.execution.dtConfig.manifest.mode === 'continuous'
          ? 'continuous_ended'
          : 'exited_nonzero';
    const outcome: ExecutionOutcomeUpdate = {
      reason: isCleanOneOff
        ? 'exited'
        : (view.observation.endReason ?? defaultFailReason),
      detail: view.observation.platformDetail,
      exitCode: view.observation.exitCode,
      at: now,
    };
    state.effectiveStatus = nextStatus;
    out.status = nextStatus;
    out.outcome = outcome;
    out.events.push(makeStatusEvent(view, 'running', nextStatus, now, outcome));
    return;
  }

  if (out.observeAt === undefined) {
    scheduleNextObserve(view, cfg, now, out);
  }
}

function applySaveCommand(state: PolicyState): boolean {
  const { view, cfg, out } = state;
  if (state.effectiveStatus !== 'running') {
    out.reply = {
      accepted: false,
      errorCode: 'conflict',
      message: `Execution cannot be saved in status "${state.effectiveStatus}"`,
    };
    return false;
  }
  if (!cfg.supportsLifecycleScripts) {
    out.reply = {
      accepted: false,
      errorCode: 'not_implemented',
      message: 'Compute provider does not support save lifecycle scripts',
    };
    return false;
  }
  if (!view.execution.dtConfig.manifest.lifecycle.save?.length) {
    out.reply = {
      accepted: false,
      errorCode: 'unprocessable_entity',
      message: 'DT configuration does not define a save lifecycle command',
    };
    return false;
  }
  if (state.effectiveActive !== undefined || state.isScriptBusy) {
    out.reply = {
      accepted: false,
      errorCode: 'conflict',
      message:
        'Execution already has an active action or unconfirmed lifecycle script',
    };
    return false;
  }
  const actionId = state.enqueueAction('save');
  out.reply = { accepted: true, actionId };
  return true;
}

function decideTerminating(
  state: PolicyState,
  isStopRequired: boolean,
  isDrainPending: boolean,
  releaseSettled: boolean,
): void {
  const { view, cfg, now, nowMs, out, isFreshFacts, isScriptBusy } = state;
  if (state.effectiveActive || out.newAction) return;

  if (!view.observation.isReachable) {
    scheduleNextObserve(view, cfg, now, out);
    return;
  }

  const userRequested = state.effectiveTerminateRequestedAt !== null;
  const hasTerminateCmd = Boolean(
    view.execution.dtConfig.manifest.lifecycle.terminate?.length,
  );
  const terminateAttempted = view.actionRuns.some(
    (a) => a.kind === 'terminate' && TERMINATE_ATTEMPTED_STATUSES.has(a.status),
  );

  if (
    userRequested &&
    state.effectiveStartedRunningAt !== null &&
    !isFreshFacts &&
    !state.anyStopSucceeded &&
    cfg.supportsLifecycleScripts &&
    hasTerminateCmd &&
    !terminateAttempted
  ) {
    out.observeAt = now;
  } else if (
    userRequested &&
    state.effectiveStartedRunningAt !== null &&
    view.observation.observedStatus === 'running' &&
    !isScriptBusy &&
    cfg.supportsLifecycleScripts &&
    hasTerminateCmd &&
    !terminateAttempted
  ) {
    state.enqueueAction('terminate');
  } else if (isStopRequired) {
    const wait = getBackoffNextAt(
      view.actionRuns,
      'stop',
      cfg.retryBackoffSec,
      nowMs,
    );
    if (wait) state.retryBackoffAt = wait;
    else state.enqueueAction('stop');
  } else if (isDrainPending) {
    out.observeAt = now;
  } else if (!releaseSettled) {
    const wait = getBackoffNextAt(
      view.actionRuns,
      'release',
      cfg.retryBackoffSec,
      nowMs,
    );
    if (wait) state.retryBackoffAt = wait;
    else state.enqueueAction('release');
  } else if (state.effectiveAbandonedAt === null) {
    const finalStatus: ExecutionStatus = userRequested
      ? 'terminated'
      : 'failed';
    const outcome: ExecutionOutcomeUpdate = userRequested
      ? {
          reason: 'terminated_on_request',
          detail: buildTerminateOutcomeDetail(view),
          exitCode: null,
          at: now,
        }
      : {
          reason: state.effectiveStopReason ?? 'platform_error',
          detail: state.effectiveStopDetail,
          exitCode: null,
          at: now,
        };
    state.effectiveStatus = finalStatus;
    out.status = finalStatus;
    out.outcome = outcome;
    out.observeAt = null;
    out.events.push(
      makeStatusEvent(view, 'terminating', finalStatus, now, outcome),
    );
    if (!state.effectiveGrantEnqueuedAt) {
      out.enqueueGrantRevoke = true;
      state.effectiveGrantEnqueuedAt = now;
    }
  }
}

function decideEnded(
  state: PolicyState,
  isStopRequired: boolean,
  isDrainPending: boolean,
  releaseSettled: boolean,
): void {
  const { view, cfg, now, nowMs, out } = state;

  if (!state.effectiveActive && !out.newAction && !state.effectiveAbandonedAt) {
    if (
      !view.observation.isReachable &&
      (isStopRequired || isDrainPending || !releaseSettled)
    ) {
      scheduleNextObserve(view, cfg, now, out);
    } else if (isStopRequired) {
      const wait = getBackoffNextAt(
        view.actionRuns,
        'stop',
        cfg.retryBackoffSec,
        nowMs,
      );
      if (wait) state.retryBackoffAt = wait;
      else state.enqueueAction('stop');
    } else if (isDrainPending) {
      out.observeAt = now;
    } else if (!releaseSettled) {
      const wait = getBackoffNextAt(
        view.actionRuns,
        'release',
        cfg.retryBackoffSec,
        nowMs,
      );
      if (wait) state.retryBackoffAt = wait;
      else state.enqueueAction('release');
    }
  }

  if (releaseSettled && !state.effectiveGrantEnqueuedAt) {
    out.enqueueGrantRevoke = true;
    state.effectiveGrantEnqueuedAt = now;
  }
}

function computeNextPassAt(
  state: PolicyState,
  maxRuntimeMs: number | null,
): Date | null {
  const wakeCandidates: number[] = [];
  if (state.effectiveStatus === 'starting') {
    wakeCandidates.push(state.startDeadlineMs);
  }
  if (state.effectiveStatus === 'running' && maxRuntimeMs !== null) {
    wakeCandidates.push(maxRuntimeMs);
  }
  if (state.retryBackoffAt) {
    wakeCandidates.push(state.retryBackoffAt.getTime());
  }

  const active = state.effectiveActive;
  const abortingNow =
    active !== undefined &&
    active.status === 'running' &&
    (active.abortRequestedAt !== null ||
      state.out.markAbortRequestedActionIds.includes(active.id));
  if (abortingNow && active) {
    wakeCandidates.push(
      active.cancelledAt
        ? active.cancelledAt.getTime() + state.cfg.abortGraceSec * 1000
        : state.nowMs,
    );
  }

  return wakeCandidates.length > 0
    ? new Date(Math.min(...wakeCandidates))
    : null;
}

export function decide(
  view: ExecutionView,
  cfg: ExecutionPolicyConfig,
  command?: ExecutionCommand,
): Decision {
  const now = view.now;
  const nowMs = now.getTime();
  const out: MutableDecision = {
    abortActionIds: [],
    cancelJobIds: [],
    interruptActionIds: [],
    markAbortRequestedActionIds: [],
    abandonRelease: false,
    enqueueGrantRevoke: false,
    events: [],
  };

  const abortedInThisPass = new Set<string>();
  const activeBefore = view.actionRuns.find(
    (a) => a.status === 'pending' || a.status === 'running',
  );
  const isFreshFacts = computeFreshFacts(view);
  const isScriptBusy = computeScriptBusy(view, isFreshFacts);

  const state: PolicyState = {
    view,
    cfg,
    now,
    nowMs,
    out,
    isFreshFacts,
    isScriptBusy,
    anyMutated: view.actionRuns.some(
      (a) => a.kind === 'provision' && a.attemptedMutation,
    ),
    anyStopSucceeded: view.actionRuns.some(
      (a) => a.kind === 'stop' && a.status === 'succeeded',
    ),
    startDeadlineMs:
      view.execution.createdAt.getTime() + cfg.startDeadlineSec * 1000,
    effectiveStatus: view.execution.status,
    effectiveStartedRunningAt: view.execution.startedRunningAt,
    effectiveTerminateRequestedAt: view.execution.terminateRequestedAt,
    effectiveStopReason: view.execution.stopReason,
    effectiveStopDetail: view.execution.stopDetail,
    effectiveAbandonedAt: view.execution.releaseAbandonedAt,
    effectiveGrantEnqueuedAt: view.execution.grantRevokeEnqueuedAt,
    effectiveActive: activeBefore,
    retryBackoffAt: null,
    enqueueAction: (kind: ExecutionActionKind): string => {
      const id = generateUuidV7(nowMs);
      out.newAction = { id, kind, createdAt: now };
      return id;
    },
    abortAction: (action: ExecutionActionRecord): void => {
      if (action.status === 'pending') {
        out.abortActionIds.push(action.id);
        abortedInThisPass.add(action.id);
        if (action.jobId) out.cancelJobIds.push(action.jobId);
      } else if (action.status === 'running') {
        if (!action.abortRequestedAt) {
          out.markAbortRequestedActionIds.push(action.id);
        }
        if (!action.cancelledAt && action.jobId) {
          out.cancelJobIds.push(action.jobId);
        }
      }
    },
  };

  // 1. Synchronous terminate command (Rows 11-12)
  if (command?.kind === 'terminate') {
    if (
      state.effectiveStatus === 'starting' ||
      state.effectiveStatus === 'running'
    ) {
      const prev = state.effectiveStatus;
      state.effectiveStatus = 'terminating';
      state.effectiveTerminateRequestedAt = now;
      out.status = 'terminating';
      out.terminateRequestedAt = now;
      out.events.push(makeStatusEvent(view, prev, 'terminating', now, null));
      if (activeBefore) {
        if (activeBefore.kind === 'provision') {
          state.abortAction(activeBefore);
        } else if (
          activeBefore.kind === 'save' &&
          activeBefore.status === 'pending'
        ) {
          state.abortAction(activeBefore);
        }
      }
      out.reply = { accepted: true, status: 'terminating' };
    } else {
      out.reply = {
        accepted: false,
        errorCode: 'conflict',
        message: `Execution cannot be terminated in status "${state.effectiveStatus}"`,
      };
      return out;
    }
  }

  state.effectiveActive =
    activeBefore && !abortedInThisPass.has(activeBefore.id)
      ? activeBefore
      : undefined;

  // 2. Active abort & grace supervision (Rows 13-14)
  applyAbortAndGraceSupervision(state);

  // 3. Permanent credential or release failures (Rows 29-30)
  applyPermanentFailures(state);

  const effectiveReleaseState = state.effectiveAbandonedAt
    ? 'abandoned'
    : deriveReleaseState(view.execution, view.resources, view.actionRuns);
  const releaseSettled = effectiveReleaseState !== 'pending';

  // 4. Starting state transitions (Rows 1-10)
  if (state.effectiveStatus === 'starting') {
    decideStarting(state);
  }

  // 5. Running state transitions (Rows 18-22) BEFORE save command (Rows 15-17)
  const effectiveMaxRuntimeSec = resolveEffectiveMaxRuntimeSec(view);
  const maxRuntimeMs =
    effectiveMaxRuntimeSec !== null && state.effectiveStartedRunningAt
      ? state.effectiveStartedRunningAt.getTime() +
        effectiveMaxRuntimeSec * 1000
      : null;

  if (state.effectiveStatus === 'running') {
    decideRunning(state, effectiveMaxRuntimeSec, maxRuntimeMs);
  }

  if (command?.kind === 'save') {
    applySaveCommand(state);
  }

  // 6. Post-running stop / final output drain / release (Rows 23-28)
  const isStopRequired =
    (state.effectiveStatus === 'terminating' ||
      state.effectiveStatus === 'completed' ||
      state.effectiveStatus === 'failed') &&
    !state.effectiveActive &&
    state.anyMutated &&
    !state.anyStopSucceeded &&
    !(
      isFreshFacts &&
      view.observation.isReachable &&
      (view.observation.observedStatus === 'ended' ||
        view.observation.observedStatus === 'gone')
    );

  const isDrainPending =
    (state.effectiveStatus === 'terminating' ||
      state.effectiveStatus === 'completed' ||
      state.effectiveStatus === 'failed') &&
    !state.effectiveActive &&
    state.anyMutated &&
    !isStopRequired &&
    !releaseSettled &&
    !isFreshFacts;

  if (state.effectiveStatus === 'terminating') {
    decideTerminating(state, isStopRequired, isDrainPending, releaseSettled);
  } else if (
    state.effectiveStatus === 'completed' ||
    state.effectiveStatus === 'failed' ||
    state.effectiveStatus === 'terminated'
  ) {
    decideEnded(state, isStopRequired, isDrainPending, releaseSettled);
  }

  // 7. Compute deterministic nextPassAt (Row 31)
  out.nextPassAt = computeNextPassAt(state, maxRuntimeMs);
  return out;
}

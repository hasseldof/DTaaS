import { IllegalExecutionTransitionError } from '../executions.errors.js';

export type ExecutionStatus =
  | 'starting'
  | 'running'
  | 'terminating'
  | 'completed'
  | 'failed'
  | 'terminated';

export type ReleaseState = 'not_needed' | 'pending' | 'released' | 'abandoned';

export type ObservedStatus = 'pending' | 'running' | 'ended' | 'gone';

export type OutcomeReason =
  | 'exited'
  | 'terminated_on_request'
  | 'start_failed'
  | 'start_timed_out'
  | 'credential_unavailable'
  | 'exited_nonzero'
  | 'out_of_memory'
  | 'platform_time_limit'
  | 'cancelled_externally'
  | 'environment_gone'
  | 'continuous_ended'
  | 'compute_provider_credential_unavailable'
  | 'release_abandoned'
  | 'platform_error';

export interface ExecutionOutcomeUpdate {
  readonly reason: OutcomeReason | string;
  readonly detail: string | null;
  readonly exitCode: number | null;
  readonly at: Date;
}

export const LEGAL_STATUS_TRANSITIONS: Readonly<
  Record<ExecutionStatus, readonly ExecutionStatus[]>
> = {
  starting: ['running', 'terminating', 'failed'],
  running: ['terminating', 'completed', 'failed'],
  terminating: ['failed', 'terminated'],
  completed: [],
  failed: [],
  terminated: [],
};

export function isLegalStatusTransition(
  from: ExecutionStatus,
  to: ExecutionStatus,
): boolean {
  return LEGAL_STATUS_TRANSITIONS[from].includes(to);
}

export function assertLegalStatusTransition(
  from: ExecutionStatus,
  to: ExecutionStatus,
): void {
  if (!isLegalStatusTransition(from, to)) {
    throw new IllegalExecutionTransitionError(from, to);
  }
}

export function isTerminalStatus(status: ExecutionStatus): boolean {
  return LEGAL_STATUS_TRANSITIONS[status].length === 0;
}

export const UNCONFIRMED_SCRIPT_STATUSES: ReadonlySet<string> = new Set([
  'timed_out',
  'interrupted',
  'aborted',
  'unreachable',
]);

interface ScriptActionLifecycleView {
  readonly kind: string;
  readonly status: string;
  readonly platformHandle: string | null;
  readonly finishedAt: Date | null;
}

interface ObservationHandleView {
  readonly lastObservedAt: Date | null;
  readonly activeLifecycleScriptHandles: readonly string[];
}

function findUnconfirmedActionHandles(
  actionRuns: readonly ScriptActionLifecycleView[],
  observation: ObservationHandleView,
): string[] {
  const lastObsAt = observation.lastObservedAt?.getTime() ?? -1;
  const activeHandles = new Set(observation.activeLifecycleScriptHandles);
  const handles: string[] = [];

  for (const action of actionRuns) {
    if (
      (action.kind === 'save' || action.kind === 'terminate') &&
      action.platformHandle !== null &&
      UNCONFIRMED_SCRIPT_STATUSES.has(action.status)
    ) {
      const finishedMs = action.finishedAt?.getTime() ?? 0;
      if (lastObsAt <= finishedMs || activeHandles.has(action.platformHandle)) {
        handles.push(action.platformHandle);
      }
    }
  }
  return handles;
}

export function findUnconfirmedScriptHandles(
  actionRuns: readonly ScriptActionLifecycleView[],
  observation: ObservationHandleView,
): string[] {
  return [
    ...new Set([
      ...observation.activeLifecycleScriptHandles,
      ...findUnconfirmedActionHandles(actionRuns, observation),
    ]),
  ];
}

export function hasActiveLifecycleScript(
  view: {
    readonly actionRuns: readonly ScriptActionLifecycleView[];
    readonly observation: ObservationHandleView;
  },
  isFreshFacts: boolean,
): boolean {
  if (
    isFreshFacts &&
    view.observation.activeLifecycleScriptHandles.length > 0
  ) {
    return true;
  }
  return (
    findUnconfirmedActionHandles(view.actionRuns, view.observation).length > 0
  );
}

export function hasFreshObservation(view: {
  readonly observation: { readonly lastObservedAt: Date | null };
  readonly actionRuns: readonly {
    readonly kind: string;
    readonly finishedAt: Date | null;
  }[];
}): boolean {
  if (!view.observation.lastObservedAt) return false;
  let maxEndedMs = -1;
  for (const action of view.actionRuns) {
    if (action.kind !== 'release' && action.finishedAt) {
      maxEndedMs = Math.max(maxEndedMs, action.finishedAt.getTime());
    }
  }
  return (
    maxEndedMs === -1 || view.observation.lastObservedAt.getTime() > maxEndedMs
  );
}

export function resolveEffectiveMaxRuntimeSec(view: {
  readonly execution: {
    readonly dtConfig: {
      readonly infrastructure: {
        readonly timeouts: { readonly maxRuntimeSec?: number };
      };
    };
    readonly computeProviderSnapshot: {
      readonly maxJobDurationSec: number;
    };
  };
}): number | null {
  const dtCap = view.execution.dtConfig.infrastructure.timeouts.maxRuntimeSec;
  const providerCap = view.execution.computeProviderSnapshot.maxJobDurationSec;
  const bounds = [dtCap, providerCap].filter(
    (v): v is number => typeof v === 'number' && v > 0,
  );
  return bounds.length > 0 ? Math.min(...bounds) : null;
}

export function deriveReleaseState(
  execution: { readonly releaseAbandonedAt: Date | null },
  resources: readonly {
    readonly releasedAt: Date | null;
    readonly abandonedAt: Date | null;
  }[],
  actionRuns: readonly {
    readonly kind: string;
    readonly status: string;
    readonly startedAt: Date | null;
    readonly attemptedMutation: boolean;
  }[],
): ReleaseState {
  if (execution.releaseAbandonedAt !== null) {
    return 'abandoned';
  }
  const hasUnreleased = resources.some(
    (r) => r.releasedAt === null && r.abandonedAt === null,
  );
  if (hasUnreleased) {
    return 'pending';
  }

  let lastProvisionIndex = -1;
  actionRuns.forEach((action, idx) => {
    if (action.kind === 'provision' && action.startedAt !== null) {
      lastProvisionIndex = idx;
    }
  });

  if (lastProvisionIndex === -1) {
    return 'not_needed';
  }

  const anyMutated = actionRuns.some(
    (action) => action.kind === 'provision' && action.attemptedMutation,
  );
  const allPreAllocClean =
    !anyMutated &&
    resources.length === 0 &&
    actionRuns.every(
      (action) =>
        action.kind !== 'provision' ||
        action.startedAt === null ||
        !['pending', 'running', 'interrupted'].includes(action.status),
    );
  if (allPreAllocClean) {
    return 'not_needed';
  }

  const hasSucceededReleaseSince = actionRuns
    .slice(lastProvisionIndex + 1)
    .some(
      (action) => action.kind === 'release' && action.status === 'succeeded',
    );
  return hasSucceededReleaseSince ? 'released' : 'pending';
}

export function deriveObservedOutcome(
  mode: 'one_off' | 'continuous',
  observation: {
    readonly observedStatus: ObservedStatus | null;
    readonly exitCode: number | null;
    readonly endReason: string | null;
    readonly platformDetail: string | null;
  },
  at: Date,
): {
  readonly status: 'completed' | 'failed';
  readonly outcome: ExecutionOutcomeUpdate;
} {
  const isCleanOneOff =
    mode === 'one_off' &&
    observation.observedStatus === 'ended' &&
    observation.exitCode === 0;
  const status: 'completed' | 'failed' = isCleanOneOff ? 'completed' : 'failed';
  const defaultFailReason: OutcomeReason =
    observation.observedStatus === 'gone'
      ? 'environment_gone'
      : mode === 'continuous'
        ? 'continuous_ended'
        : 'exited_nonzero';
  return {
    status,
    outcome: {
      reason: isCleanOneOff
        ? 'exited'
        : (observation.endReason ?? defaultFailReason),
      detail: observation.platformDetail,
      exitCode: observation.exitCode,
      at,
    },
  };
}

export function createDefaultObservation(executionId: string): {
  readonly executionId: string;
  readonly observeAt: Date | null;
  readonly lastAttemptAt: Date | null;
  readonly isReachable: boolean;
  readonly unreachableSince: Date | null;
  readonly failureReason: string | null;
  readonly lastObservedAt: Date | null;
  readonly observedStatus: ObservedStatus | null;
  readonly executeStartedAt: Date | null;
  readonly exitCode: number | null;
  readonly endReason: string | null;
  readonly platformDetail: string | null;
  readonly activeLifecycleScriptHandles: readonly string[];
  readonly logCursor: string | null;
} {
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

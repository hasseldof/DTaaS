import { describe, expect, it } from '@jest/globals';
import {
  decide,
  type ExecutionActionRecord,
  type ExecutionObservationRecord,
  type ExecutionPolicyConfig,
  type ExecutionRecord,
  type ExecutionResourceRecord,
  type ExecutionView,
} from '../../../src/executions/index.js';

const baseTime = new Date('2026-12-04T12:00:00.000Z');
const tPlus = (sec: number) => new Date(baseTime.getTime() + sec * 1000);

function makePolicy(
  overrides: Partial<ExecutionPolicyConfig> = {},
): ExecutionPolicyConfig {
  return {
    startDeadlineSec: 600,
    observeIntervalSec: 5,
    abortGraceSec: 30,
    maxProvisionAttempts: 5,
    retryBackoffSec: [2, 5, 15],
    supportsLifecycleScripts: true,
    ...overrides,
  };
}

function makeView(
  execOverrides: Partial<ExecutionRecord> = {},
  actionRuns: readonly ExecutionActionRecord[] = [],
  resources: readonly ExecutionResourceRecord[] = [],
  obsOverrides: Partial<ExecutionObservationRecord> = {},
  now: Date = baseTime,
): ExecutionView {
  const execution: ExecutionRecord = {
    id: 'exec-1',
    dtId: 'dt-1',
    dtVersion: '1.0.0',
    ownerType: 'user',
    ownerId: 'alice',
    dtConfig: {
      manifest: {
        id: 'dt-1',
        version: '1.0.0',
        mode: 'one_off',
        workingDir: '/dt',
        lifecycle: {
          execute: ['run.sh'],
          save: ['save.sh'],
          terminate: ['term.sh'],
        },
      },
      assets: [],
      infrastructure: {
        image: 'alpine:3.20',
        timeouts: {
          stagingSec: 60,
          maxRuntimeSec: 300,
          saveSec: 30,
          terminateSec: 30,
        },
      },
      externalServices: [],
      physicalTwins: [],
      rawDocuments: [],
    },
    computeProviderId: 'cp-1',
    computeProviderKind: 'docker',
    computeProviderSnapshot: {
      computeProviderId: 'cp-1',
      name: 'local-docker',
      providerKind: 'docker',
      maxJobDurationSec: 0,
      config: { url: 'http://docker:2375' },
      capabilities: {},
    },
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
    nextPassAt: null,
    createdAt: baseTime,
    updatedAt: baseTime,
    ...execOverrides,
  };

  const observation: ExecutionObservationRecord = {
    executionId: execution.id,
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
    ...obsOverrides,
  };

  return { now, execution, resources, actionRuns, observation };
}

function makeAction(
  overrides: Partial<ExecutionActionRecord> = {},
): ExecutionActionRecord {
  return {
    id: 'act-1',
    executionId: 'exec-1',
    kind: 'provision',
    jobId: 'job-1',
    status: 'succeeded',
    resultPhase: 'running',
    platformHandle: null,
    attemptedMutation: true,
    exitCode: null,
    failureReason: null,
    failureDetail: null,
    createdAt: tPlus(1),
    abortRequestedAt: null,
    cancelledAt: null,
    startedAt: tPlus(2),
    finishedAt: tPlus(3),
    ...overrides,
  };
}

describe('ExecutionPolicy.decide() transition matrix', () => {
  it('enqueues provision on initial starting state (Row 1) and promotes Docker to running (Row 6)', () => {
    const row1 = decide(makeView(), makePolicy());
    expect(row1.newAction?.kind).toBe('provision');
    expect(row1.nextPassAt).toEqual(tPlus(600));

    const row6 = decide(
      makeView(
        { status: 'starting' },
        [
          makeAction({
            kind: 'provision',
            status: 'succeeded',
            resultPhase: 'running',
          }),
        ],
        [],
        {},
        tPlus(5),
      ),
      makePolicy(),
    );
    expect(row6.status).toBe('running');
    expect(row6.startedRunningAt).toEqual(tPlus(5));
    expect(row6.events[0]).toMatchObject({
      eventType: 'execution.status_changed',
      previousStatus: 'starting',
      status: 'running',
    });
  });

  it('handles GitLab pending -> fast completion dual events when executeStartedAt set (Row 8) vs pre-execute failure (FR8)', () => {
    const provPending = makeAction({
      kind: 'provision',
      status: 'succeeded',
      resultPhase: 'pending',
      finishedAt: tPlus(4),
    });

    // Fast one-off completion between polls -> emits running THEN completed!
    const fastComplete = decide(
      makeView(
        { status: 'starting', computeProviderKind: 'gitlab' },
        [provPending],
        [
          {
            id: 'res-1',
            executionId: 'exec-1',
            executionActionId: 'act-1',
            resourceKind: 'GITLAB_PIPELINE',
            platformHandle: 'proj:10',
            allocatedAt: tPlus(3),
            releaseRequestedAt: null,
            releasedAt: tPlus(12),
            abandonedAt: null,
          },
        ],
        {
          isReachable: true,
          lastObservedAt: tPlus(10),
          observedStatus: 'ended',
          executeStartedAt: tPlus(7),
          exitCode: 0,
        },
        tPlus(10),
      ),
      makePolicy({ supportsLifecycleScripts: false }),
    );
    expect(fastComplete.status).toBe('completed');
    expect(fastComplete.startedRunningAt).toEqual(tPlus(7));
    expect(fastComplete.events).toHaveLength(2);
    expect(fastComplete.events[0]).toMatchObject({
      previousStatus: 'starting',
      status: 'running',
      occurredAt: tPlus(7).toISOString(),
    });
    expect(fastComplete.events[1]).toMatchObject({
      previousStatus: 'running',
      status: 'completed',
    });

    // Pre-execute stage failure -> direct starting -> failed (no running event)
    const preExecFail = decide(
      makeView(
        { status: 'starting', computeProviderKind: 'gitlab' },
        [provPending],
        [],
        {
          isReachable: true,
          lastObservedAt: tPlus(10),
          observedStatus: 'ended',
          executeStartedAt: null,
          endReason: 'start_failed',
        },
        tPlus(10),
      ),
      makePolicy({ supportsLifecycleScripts: false }),
    );
    expect(preExecFail.status).toBe('failed');
    expect(preExecFail.events).toHaveLength(1);
    expect(preExecFail.events[0]).toMatchObject({
      previousStatus: 'starting',
      status: 'failed',
    });
  });

  it('distinguishes pre-alloc start failure fast-path vs post-mutation terminating failure-stop (Rows 2, 10, 27)', () => {
    const preAllocFail = decide(
      makeView(
        { status: 'starting' },
        [
          makeAction({
            kind: 'provision',
            status: 'failed',
            attemptedMutation: false,
            failureReason: 'start_failed',
            failureDetail: 'image not found',
          }),
        ],
        [],
        {},
        tPlus(10),
      ),
      makePolicy(),
    );
    expect(preAllocFail.status).toBe('failed');
    expect(preAllocFail.enqueueGrantRevoke).toBe(true);

    const postMutFail = decide(
      makeView(
        { status: 'starting' },
        [
          makeAction({
            kind: 'provision',
            status: 'failed',
            attemptedMutation: true,
            failureReason: 'start_failed',
            failureDetail: 'daemon failed mid-start',
          }),
        ],
        [],
        {},
        tPlus(10),
      ),
      makePolicy(),
    );
    expect(postMutFail.status).toBe('terminating');
    expect(postMutFail.stopCause).toEqual({
      reason: 'start_failed',
      detail: 'daemon failed mid-start',
    });
    expect(postMutFail.newAction?.kind).toBe('stop');
  });

  it('gives maxRuntimeSec precedence over NF17 unreachability and terminates without running FR22 script (Row 21 vs Row 22)', () => {
    const view = makeView(
      { status: 'running', startedRunningAt: tPlus(10) },
      [
        makeAction({
          kind: 'provision',
          status: 'succeeded',
          finishedAt: tPlus(10),
        }),
      ],
      [],
      {
        isReachable: false,
        unreachableSince: tPlus(100),
        lastAttemptAt: tPlus(300),
      },
      tPlus(310),
    );
    const d = decide(view, makePolicy());
    expect(d.status).toBe('terminating');
    expect(d.stopCause?.reason).toBe('platform_time_limit');
    expect(d.events[0]).toMatchObject({ status: 'terminating' });
  });

  it('enforces save preconditions (Rows 15-17) and busy script lock', () => {
    const unconfirmedSave = makeAction({
      id: 'save-1',
      kind: 'save',
      status: 'timed_out',
      platformHandle: 'exec-busy-1',
      finishedAt: tPlus(20),
    });

    const busyReject = decide(
      makeView(
        { status: 'running', startedRunningAt: tPlus(5) },
        [makeAction({ finishedAt: tPlus(5) }), unconfirmedSave],
        [],
        { isReachable: true, lastObservedAt: tPlus(15) },
        tPlus(25),
      ),
      makePolicy(),
      { kind: 'save' },
    );
    expect(busyReject.reply).toMatchObject({
      accepted: false,
      errorCode: 'conflict',
    });

    const clearedAccept = decide(
      makeView(
        { status: 'running', startedRunningAt: tPlus(5) },
        [makeAction({ finishedAt: tPlus(5) }), unconfirmedSave],
        [],
        {
          isReachable: true,
          lastObservedAt: tPlus(30),
          activeLifecycleScriptHandles: [],
        },
        tPlus(35),
      ),
      makePolicy(),
      { kind: 'save' },
    );
    expect(clearedAccept.reply).toMatchObject({ accepted: true });
    expect(clearedAccept.newAction?.kind).toBe('save');
  });

  it('executes full user termination sequence (terminate script -> stop -> drain -> release -> terminated, FR20-FR24)', () => {
    const resRecord: ExecutionResourceRecord = {
      id: 'r1',
      executionId: 'exec-1',
      executionActionId: 'act-1',
      resourceKind: 'DOCKER_CONTAINER',
      platformHandle: 'dtaas-exec-1',
      allocatedAt: tPlus(2),
      releaseRequestedAt: null,
      releasedAt: null,
      abandonedAt: null,
    };

    // 1. Running idle + user terminate -> schedules terminate script (facts fresh & running)
    const stepTermCmd = decide(
      makeView(
        { status: 'running', startedRunningAt: tPlus(5) },
        [makeAction({ finishedAt: tPlus(5) })],
        [resRecord],
        {
          isReachable: true,
          lastObservedAt: tPlus(10),
          observedStatus: 'running',
        },
        tPlus(20),
      ),
      makePolicy(),
      { kind: 'terminate' },
    );
    expect(stepTermCmd.reply).toEqual({
      accepted: true,
      status: 'terminating',
    });
    expect(stepTermCmd.newAction?.kind).toBe('terminate');

    // Second terminate while already terminating -> 409 Conflict (FR24)
    const dupTerm = decide(
      makeView({ status: 'terminating' }, [], [resRecord], {}, tPlus(21)),
      makePolicy(),
      { kind: 'terminate' },
    );
    expect(dupTerm.reply).toMatchObject({
      accepted: false,
      errorCode: 'conflict',
    });

    // 2. Terminate script failed (FR23) -> still proceeds to stop -> final drain -> release
    const termFailed = makeAction({
      id: 'act-term',
      kind: 'terminate',
      status: 'failed',
      failureReason: 'script_failed',
      failureDetail: 'exit code 2',
      finishedAt: tPlus(25),
    });
    const stepStop = decide(
      makeView(
        {
          status: 'terminating',
          startedRunningAt: tPlus(5),
          terminateRequestedAt: tPlus(20),
        },
        [makeAction({ finishedAt: tPlus(5) }), termFailed],
        [resRecord],
        {
          isReachable: true,
          lastObservedAt: tPlus(10),
          observedStatus: 'running',
        },
        tPlus(26),
      ),
      makePolicy(),
    );
    expect(stepStop.newAction?.kind).toBe('stop');

    // 3. Stop succeeded -> requests final output drain (FR13)
    const stopOk = makeAction({
      id: 'act-stop',
      kind: 'stop',
      status: 'succeeded',
      finishedAt: tPlus(28),
    });
    const stepDrain = decide(
      makeView(
        {
          status: 'terminating',
          startedRunningAt: tPlus(5),
          terminateRequestedAt: tPlus(20),
        },
        [makeAction({ finishedAt: tPlus(5) }), termFailed, stopOk],
        [resRecord],
        {
          isReachable: true,
          lastObservedAt: tPlus(10),
          observedStatus: 'running',
        },
        tPlus(29),
      ),
      makePolicy(),
    );
    expect(stepDrain.observeAt).toEqual(tPlus(29));
    expect(stepDrain.newAction).toBeUndefined();

    // 4. Fresh obs after stop -> triggers release
    const stepRelease = decide(
      makeView(
        {
          status: 'terminating',
          startedRunningAt: tPlus(5),
          terminateRequestedAt: tPlus(20),
        },
        [makeAction({ finishedAt: tPlus(5) }), termFailed, stopOk],
        [resRecord],
        {
          isReachable: true,
          lastObservedAt: tPlus(30),
          observedStatus: 'ended',
        },
        tPlus(31),
      ),
      makePolicy(),
    );
    expect(stepRelease.newAction?.kind).toBe('release');

    // 5. Release settled -> terminated carrying FR23 script failure note & enqueues grant-revoke
    const releaseOk = makeAction({
      id: 'act-rel',
      kind: 'release',
      status: 'succeeded',
      finishedAt: tPlus(33),
    });
    const settled = decide(
      makeView(
        {
          status: 'terminating',
          startedRunningAt: tPlus(5),
          terminateRequestedAt: tPlus(20),
        },
        [makeAction({ finishedAt: tPlus(5) }), termFailed, stopOk, releaseOk],
        [{ ...resRecord, releasedAt: tPlus(33) }],
        {
          isReachable: true,
          lastObservedAt: tPlus(30),
          observedStatus: 'ended',
        },
        tPlus(34),
      ),
      makePolicy(),
    );
    expect(settled.status).toBe('terminated');
    expect(settled.outcome).toMatchObject({
      reason: 'terminated_on_request',
      detail: expect.stringContaining('exit code 2'),
    });
    expect(settled.enqueueGrantRevoke).toBe(true);
  });

  it('abandons release on permanent credential/release failure (Rows 29-30)', () => {
    const view = makeView(
      { status: 'running', startedRunningAt: tPlus(5) },
      [makeAction({ finishedAt: tPlus(5) })],
      [
        {
          id: 'r1',
          executionId: 'exec-1',
          executionActionId: 'act-1',
          resourceKind: 'DOCKER_CONTAINER',
          platformHandle: 'c1',
          allocatedAt: tPlus(2),
          releaseRequestedAt: null,
          releasedAt: null,
          abandonedAt: null,
        },
      ],
      {
        isReachable: false,
        lastAttemptAt: tPlus(20),
        failureReason: 'compute_provider_credential_unavailable',
        platformDetail: 'Token revoked',
      },
      tPlus(21),
    );
    const d = decide(view, makePolicy());
    expect(d.abandonRelease).toBe(true);
    expect(d.status).toBe('failed');
    expect(d.outcome?.reason).toBe('compute_provider_credential_unavailable');
    expect(d.enqueueGrantRevoke).toBe(true);
  });

  it('aborts starting provision on terminate, interrupts hung aborts after grace, and ends naturally on exit/OOM/gone (Rows 2, 11, 14, 19-20)', () => {
    const runningProv = makeAction({
      id: 'prov-running',
      kind: 'provision',
      status: 'running',
      attemptedMutation: true,
      jobId: 'job-prov',
    });

    // Terminate during running provision -> terminating + abortRequested + cancelJobIds
    const abortStart = decide(
      makeView({ status: 'starting' }, [runningProv], [], {}, tPlus(15)),
      makePolicy(),
      { kind: 'terminate' },
    );
    expect(abortStart.status).toBe('terminating');
    expect(abortStart.markAbortRequestedActionIds).toEqual(['prov-running']);
    expect(abortStart.cancelJobIds).toEqual(['job-prov']);

    // Hung aborted action past abortGraceSec -> interrupted (Row 14)
    const pastGrace = decide(
      makeView(
        { status: 'terminating', terminateRequestedAt: tPlus(15) },
        [
          {
            ...runningProv,
            abortRequestedAt: tPlus(15),
            cancelledAt: tPlus(16),
          },
        ],
        [],
        {},
        tPlus(50),
      ),
      makePolicy(),
    );
    expect(pastGrace.interruptActionIds).toEqual(['prov-running']);

    // Start deadline exceeded with pre-alloc fast-path -> failed start_timed_out (Row 2)
    const timedOutStart = decide(
      makeView({ status: 'starting' }, [], [], {}, tPlus(601)),
      makePolicy(),
    );
    expect(timedOutStart.status).toBe('failed');
    expect(timedOutStart.outcome?.reason).toBe('start_timed_out');

    // Running natural completion (ONE_OFF exit 0 -> completed, CONTINUOUS exit 1 -> failed)
    const completed = decide(
      makeView(
        { status: 'running', startedRunningAt: tPlus(5) },
        [makeAction({ finishedAt: tPlus(5) })],
        [],
        {
          isReachable: true,
          lastObservedAt: tPlus(20),
          observedStatus: 'ended',
          exitCode: 0,
        },
        tPlus(21),
      ),
      makePolicy(),
    );
    expect(completed.status).toBe('completed');
    expect(completed.outcome?.reason).toBe('exited');

    const gone = decide(
      makeView(
        { status: 'running', startedRunningAt: tPlus(5) },
        [makeAction({ finishedAt: tPlus(5) })],
        [],
        {
          isReachable: true,
          lastObservedAt: tPlus(20),
          observedStatus: 'gone',
        },
        tPlus(21),
      ),
      makePolicy(),
    );
    expect(gone.status).toBe('failed');
    expect(gone.outcome?.reason).toBe('environment_gone');
  });

  it('enforces the tighter positive bound between dt.maxRuntimeSec and provider.maxJobDurationSec', () => {
    // Provider cap (120s) tighter than omitted dt maxRuntimeSec -> terminates at 120s
    const baseView = makeView();
    const providerCapped = decide(
      makeView(
        {
          status: 'running',
          startedRunningAt: tPlus(10),
          dtConfig: {
            ...baseView.execution.dtConfig,
            infrastructure: {
              ...baseView.execution.dtConfig.infrastructure,
              timeouts: { stagingSec: 60, saveSec: 30, terminateSec: 30 },
            },
          },
          computeProviderSnapshot: {
            ...baseView.execution.computeProviderSnapshot,
            maxJobDurationSec: 120,
          },
        },
        [makeAction({ finishedAt: tPlus(10) })],
        [],
        {
          isReachable: true,
          lastObservedAt: tPlus(129),
          observedStatus: 'running',
        },
        tPlus(130),
      ),
      makePolicy(),
    );
    expect(providerCapped.status).toBe('terminating');
    expect(providerCapped.stopCause?.reason).toBe('platform_time_limit');
    expect(providerCapped.stopCause?.detail).toContain('120s');

    // DT cap (300s) looser than provider cap (120s) -> provider cap (120s) wins
    const bothSet = decide(
      makeView(
        {
          status: 'running',
          startedRunningAt: tPlus(10),
          computeProviderSnapshot: {
            ...baseView.execution.computeProviderSnapshot,
            maxJobDurationSec: 120,
          },
        },
        [makeAction({ finishedAt: tPlus(10) })],
        [],
        {
          isReachable: true,
          lastObservedAt: tPlus(129),
          observedStatus: 'running',
        },
        tPlus(130),
      ),
      makePolicy(),
    );
    expect(bothSet.status).toBe('terminating');
    expect(bothSet.stopCause?.detail).toContain('120s');
  });

  it('schedules nextPassAt on abort pass, orders maxRuntimeSec before save, normalizes Row 8/10 reasons, and pauses release while unreachable', () => {
    // 1. Abort pass sets nextPassAt to now (never null) so grace timer is always scheduled
    const runningProv = makeAction({
      id: 'prov-running',
      kind: 'provision',
      status: 'running',
      attemptedMutation: true,
      jobId: 'job-prov',
    });
    const abortPass = decide(
      makeView({ status: 'starting' }, [runningProv], [], {}, tPlus(15)),
      makePolicy(),
      { kind: 'terminate' },
    );
    expect(abortPass.markAbortRequestedActionIds).toEqual(['prov-running']);
    expect(abortPass.nextPassAt).toEqual(tPlus(15));

    // 2. Save command on a pass where maxRuntimeSec already expired -> terminates and rejects save with 409
    const saveAfterMaxRuntime = decide(
      makeView(
        { status: 'running', startedRunningAt: tPlus(10) },
        [makeAction({ finishedAt: tPlus(10) })],
        [],
        { isReachable: true, lastObservedAt: tPlus(300) },
        tPlus(310),
      ),
      makePolicy(),
      { kind: 'save' },
    );
    expect(saveAfterMaxRuntime.status).toBe('terminating');
    expect(saveAfterMaxRuntime.stopCause?.reason).toBe('platform_time_limit');
    expect(saveAfterMaxRuntime.reply).toMatchObject({
      accepted: false,
      errorCode: 'conflict',
    });

    // 3. Row 10 normalizes timed_out -> start_timed_out and interrupted -> start_failed
    const provTimedOut = decide(
      makeView(
        { status: 'starting' },
        [
          makeAction({
            kind: 'provision',
            status: 'timed_out',
            attemptedMutation: true,
            failureReason: 'timed_out',
          }),
        ],
        [],
        {},
        tPlus(70),
      ),
      makePolicy(),
    );
    expect(provTimedOut.status).toBe('terminating');
    expect(provTimedOut.stopCause?.reason).toBe('start_timed_out');

    // 4. Row 8 gone without endReason falls back to environment_gone
    const provPending = makeAction({
      kind: 'provision',
      status: 'succeeded',
      resultPhase: 'pending',
      finishedAt: tPlus(4),
    });
    const startingGone = decide(
      makeView(
        { status: 'starting', computeProviderKind: 'gitlab' },
        [provPending],
        [],
        {
          isReachable: true,
          lastObservedAt: tPlus(10),
          observedStatus: 'gone',
          endReason: null,
        },
        tPlus(10),
      ),
      makePolicy({ supportsLifecycleScripts: false }),
    );
    expect(startingGone.status).toBe('failed');
    expect(startingGone.outcome?.reason).toBe('environment_gone');

    // 5. decideEnded pauses release while !observation.isReachable
    const resRecord: ExecutionResourceRecord = {
      id: 'r1',
      executionId: 'exec-1',
      executionActionId: 'act-1',
      resourceKind: 'DOCKER_CONTAINER',
      platformHandle: 'dtaas-exec-1',
      allocatedAt: tPlus(2),
      releaseRequestedAt: null,
      releasedAt: null,
      abandonedAt: null,
    };
    const endedUnreachable = decide(
      makeView(
        { status: 'completed', outcomeReason: 'exited', outcomeAt: tPlus(20) },
        [makeAction({ finishedAt: tPlus(5) })],
        [resRecord],
        {
          isReachable: false,
          unreachableSince: tPlus(21),
          lastAttemptAt: tPlus(21),
        },
        tPlus(22),
      ),
      makePolicy(),
    );
    expect(endedUnreachable.newAction).toBeUndefined();
    expect(endedUnreachable.observeAt).toEqual(tPlus(26));
  });
});

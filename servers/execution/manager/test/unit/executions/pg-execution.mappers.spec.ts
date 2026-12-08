import { describe, expect, it } from '@jest/globals';
import {
  mapExecutionActionRow,
  mapExecutionObservationRow,
  mapExecutionOutputRow,
  mapExecutionResourceRow,
  mapExecutionRow,
} from '../../../src/executions/repositories/pg-execution.mappers.js';

describe('pg-execution.mappers', () => {
  it('maps SQL rows with Date and ISO string timestamps to domain records', () => {
    const nowIso = '2026-12-04T12:00:00.000Z';
    const exec = mapExecutionRow({
      execution_id: 'ex-1',
      dt_id: 'dt-1',
      dt_version: '1.0.0',
      owner_type: 'user',
      owner_id: 'alice',
      dt_config: {} as never,
      compute_provider_id: 'cp-1',
      compute_provider_kind: 'docker',
      compute_provider_snapshot: {
        computeProviderId: 'cp-1',
        name: 'local',
        providerKind: 'docker',
        maxJobDurationSec: 0,
        config: { url: 'http://docker:2375' },
        capabilities: {},
      },
      status: 'terminated',
      started_running_at: new Date(nowIso),
      outcome_reason: 'terminated_on_request',
      outcome_detail: 'ok',
      exit_code: 0,
      outcome_at: nowIso as unknown as Date,
      terminate_requested_at: nowIso as unknown as Date,
      stop_reason: null,
      stop_detail: null,
      release_abandoned_at: null,
      grant_revoke_enqueued_at: nowIso as unknown as Date,
      next_pass_at: null,
      created_at: nowIso as unknown as Date,
      updated_at: new Date(nowIso),
    });
    expect(exec.id).toBe('ex-1');
    expect(exec.startedRunningAt).toBeInstanceOf(Date);
    expect(exec.outcomeAt).toBeInstanceOf(Date);

    const act = mapExecutionActionRow({
      execution_action_id: 'act-1',
      execution_id: 'ex-1',
      kind: 'save',
      job_id: 'job-1',
      status: 'succeeded',
      result_phase: null,
      platform_handle: 'h1',
      attempted_mutation: false,
      exit_code: 0,
      failure_reason: null,
      failure_detail: null,
      created_at: new Date(nowIso),
      abort_requested_at: null,
      cancelled_at: null,
      started_at: nowIso as unknown as Date,
      finished_at: new Date(nowIso),
    });
    expect(act.id).toBe('act-1');

    const res = mapExecutionResourceRow({
      execution_resource_id: 'res-1',
      execution_id: 'ex-1',
      execution_action_id: 'act-1',
      resource_kind: 'DOCKER_CONTAINER',
      platform_handle: 'c-1',
      allocated_at: new Date(nowIso),
      release_requested_at: null,
      released_at: nowIso as unknown as Date,
      abandoned_at: null,
    });
    expect(res.releasedAt).toBeInstanceOf(Date);

    const obs = mapExecutionObservationRow({
      execution_id: 'ex-1',
      observe_at: null,
      last_attempt_at: new Date(nowIso),
      is_reachable: false,
      unreachable_since: new Date(nowIso),
      failure_reason: 'unreachable',
      last_observed_at: null,
      observed_status: 'running',
      execute_started_at: null,
      exit_code: null,
      end_reason: null,
      platform_detail: 'timeout',
      active_lifecycle_script_handles: ['e1'],
      log_cursor: 'cur-1',
    });
    expect(obs.activeLifecycleScriptHandles).toEqual(['e1']);

    const out = mapExecutionOutputRow({
      execution_output_id: '42',
      execution_id: 'ex-1',
      execution_action_id: null,
      source: 'execute',
      content: 'hello',
      observed_at: new Date(nowIso),
    });
    expect(out.id).toBe(42);
    expect(out.observedAt).toBe(nowIso);
  });
});

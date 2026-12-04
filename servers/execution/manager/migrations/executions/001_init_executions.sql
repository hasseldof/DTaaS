CREATE TABLE execution (
  execution_id               UUID PRIMARY KEY,
  dt_id                      TEXT NOT NULL,
  dt_version                 TEXT NOT NULL,
  owner_type                 TEXT NOT NULL CHECK (owner_type IN ('user')),
  owner_id                   TEXT NOT NULL,
  dt_config                  JSONB NOT NULL,
  compute_provider_id        UUID NOT NULL,
  compute_provider_kind      TEXT NOT NULL CHECK (compute_provider_kind IN ('docker', 'gitlab')),
  compute_provider_snapshot  JSONB NOT NULL,
  status                     TEXT NOT NULL CHECK (status IN (
                               'starting', 'running', 'terminating', 'completed', 'failed', 'terminated')),
  started_running_at         TIMESTAMPTZ NULL,
  outcome_reason             TEXT NULL,
  outcome_detail             TEXT NULL,
  exit_code                  INTEGER NULL,
  outcome_at                 TIMESTAMPTZ NULL,
  terminate_requested_at     TIMESTAMPTZ NULL,
  stop_reason                TEXT NULL,
  stop_detail                TEXT NULL,
  release_abandoned_at       TIMESTAMPTZ NULL,
  grant_revoke_enqueued_at   TIMESTAMPTZ NULL,
  next_pass_at               TIMESTAMPTZ NULL,
  created_at                 TIMESTAMPTZ NOT NULL,
  updated_at                 TIMESTAMPTZ NOT NULL
);

CREATE INDEX execution_owner_created_idx
  ON execution (owner_type, owner_id, created_at DESC);
CREATE INDEX execution_due_pass_idx
  ON execution (next_pass_at) WHERE next_pass_at IS NOT NULL;
CREATE INDEX execution_active_provider_idx
  ON execution (compute_provider_id)
  WHERE status IN ('starting', 'running', 'terminating') OR grant_revoke_enqueued_at IS NULL;

CREATE TABLE execution_action (
  execution_action_id UUID PRIMARY KEY,
  execution_id        UUID NOT NULL REFERENCES execution(execution_id) ON DELETE CASCADE,
  kind                TEXT NOT NULL CHECK (kind IN ('provision', 'save', 'terminate', 'stop', 'release')),
  job_id              TEXT NULL,
  status              TEXT NOT NULL CHECK (status IN (
                        'pending', 'running', 'succeeded', 'failed',
                        'unreachable', 'aborted', 'timed_out', 'interrupted')),
  result_phase        TEXT NULL CHECK (result_phase IN ('pending', 'running')),
  platform_handle     TEXT NULL,
  attempted_mutation  BOOLEAN NOT NULL DEFAULT FALSE,
  exit_code           INTEGER NULL,
  failure_reason      TEXT NULL,
  failure_detail      TEXT NULL,
  created_at          TIMESTAMPTZ NOT NULL,
  abort_requested_at  TIMESTAMPTZ NULL,
  cancelled_at        TIMESTAMPTZ NULL,
  started_at          TIMESTAMPTZ NULL,
  finished_at         TIMESTAMPTZ NULL
);

CREATE UNIQUE INDEX execution_action_single_active_uidx
  ON execution_action (execution_id) WHERE status IN ('pending', 'running');

CREATE TABLE execution_resource (
  execution_resource_id UUID PRIMARY KEY,
  execution_id          UUID NOT NULL REFERENCES execution(execution_id) ON DELETE CASCADE,
  execution_action_id   UUID NOT NULL REFERENCES execution_action(execution_action_id),
  resource_kind         TEXT NOT NULL,
  platform_handle       TEXT NOT NULL,
  allocated_at          TIMESTAMPTZ NOT NULL,
  release_requested_at  TIMESTAMPTZ NULL,
  released_at           TIMESTAMPTZ NULL,
  abandoned_at          TIMESTAMPTZ NULL
);

CREATE TABLE execution_observation (
  execution_id                    UUID PRIMARY KEY REFERENCES execution(execution_id) ON DELETE CASCADE,
  observe_at                      TIMESTAMPTZ NULL,
  last_attempt_at                 TIMESTAMPTZ NULL,
  is_reachable                    BOOLEAN NOT NULL DEFAULT TRUE,
  unreachable_since               TIMESTAMPTZ NULL,
  failure_reason                  TEXT NULL,
  last_observed_at                TIMESTAMPTZ NULL,
  observed_status                 TEXT NULL CHECK (observed_status IN ('pending', 'running', 'ended', 'gone')),
  execute_started_at              TIMESTAMPTZ NULL,
  exit_code                       INTEGER NULL,
  end_reason                      TEXT NULL,
  platform_detail                 TEXT NULL,
  active_lifecycle_script_handles JSONB NOT NULL DEFAULT '[]'::jsonb,
  log_cursor                      TEXT NULL
);

CREATE INDEX execution_observation_due_idx
  ON execution_observation (observe_at) WHERE observe_at IS NOT NULL;

CREATE TABLE execution_output (
  execution_output_id BIGSERIAL PRIMARY KEY,
  execution_id        UUID NOT NULL REFERENCES execution(execution_id) ON DELETE CASCADE,
  execution_action_id UUID NULL REFERENCES execution_action(execution_action_id),
  source              TEXT NOT NULL,
  content             TEXT NOT NULL,
  observed_at         TIMESTAMPTZ NOT NULL
);

CREATE INDEX execution_output_exec_idx ON execution_output (execution_id, execution_output_id);

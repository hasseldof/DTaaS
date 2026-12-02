CREATE TABLE compute_provider (
  compute_provider_id     UUID PRIMARY KEY,
  name                    TEXT NOT NULL,
  display_name            TEXT NOT NULL,
  owner_type              TEXT NOT NULL CHECK (owner_type IN ('user', 'platform')),
  owner_id                TEXT NULL,
  provider_kind           TEXT NOT NULL CHECK (provider_kind IN ('docker', 'gitlab')),
  os                      TEXT NOT NULL,
  arch                    TEXT NOT NULL,
  is_continuous_supported BOOLEAN NOT NULL,
  max_job_duration_sec    INTEGER NOT NULL DEFAULT 0,
  priority                INTEGER NOT NULL DEFAULT 0,
  capabilities            JSONB NOT NULL DEFAULT '{}'::jsonb,
  config                  JSONB NOT NULL,
  credential_metadata_id  UUID NULL,
  managed_by              TEXT NOT NULL CHECK (managed_by IN ('api', 'config')),
  status                  TEXT NOT NULL CHECK (status IN ('ready', 'disabled')),
  deleting_at             TIMESTAMPTZ NULL,
  created_at              TIMESTAMPTZ NOT NULL,
  updated_at              TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX compute_provider_name_uidx
  ON compute_provider (owner_type, COALESCE(owner_id, ''), name);

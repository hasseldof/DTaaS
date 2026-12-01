CREATE TABLE credential_metadata (
  credential_metadata_id UUID PRIMARY KEY,
  name                   TEXT NOT NULL,
  owner_type             TEXT NOT NULL CHECK (owner_type IN ('user', 'platform')),
  owner_id               TEXT NULL,
  domain                 TEXT NOT NULL CHECK (domain IN (
                           'compute_provider', 'container_registry', 'asset_store',
                           'external_service', 'physical_twin')),
  payload_kind           TEXT NOT NULL CHECK (payload_kind IN (
                           'token', 'basic', 'key_pair', 'tls_client_cert')),
  host                   TEXT NULL,
  secret_ref             TEXT NOT NULL,
  secret_version         INTEGER NULL,
  managed_by             TEXT NOT NULL CHECK (managed_by IN ('api', 'config')),
  created_at             TIMESTAMPTZ NOT NULL,
  rotated_at             TIMESTAMPTZ NULL,
  deleting_at            TIMESTAMPTZ NULL,
  deleted_at             TIMESTAMPTZ NULL,
  purged_at              TIMESTAMPTZ NULL
);

CREATE UNIQUE INDEX credential_metadata_active_name_uidx
  ON credential_metadata (owner_type, COALESCE(owner_id, ''), name)
  WHERE deleted_at IS NULL;

CREATE TABLE execution_grant (
  execution_id UUID PRIMARY KEY,
  created_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ NULL
);

CREATE TABLE execution_grant_binding (
  execution_id           UUID NOT NULL REFERENCES execution_grant(execution_id) ON DELETE CASCADE,
  binding_key            TEXT NOT NULL,
  credential_metadata_id UUID NOT NULL REFERENCES credential_metadata(credential_metadata_id),
  domain                 TEXT NOT NULL,
  PRIMARY KEY (execution_id, binding_key)
);

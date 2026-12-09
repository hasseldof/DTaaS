export {
  ConfiguredCredentialNotFoundError,
  CredentialAlreadyExistsError,
  CredentialBindingConflictError,
  CredentialBindingError,
  type CredentialBindingErrorReason,
  CredentialNotFoundError,
  CredentialPurgeQueueNotConfiguredError,
  CredentialUnavailableError,
  SecretPayloadInvalidError,
  SecretStoreUnavailableError,
  SecretWriteConflictError,
} from './credentials.errors.js';
export { default as CredentialsModule } from './credentials.module.js';
export {
  COMPUTE_PROVIDER_CREDENTIAL_CHECK,
  CREDENTIAL_CONFIG_SYNC,
  CREDENTIAL_LOOKUP,
  CREDENTIAL_PURGE_QUEUE,
  CREDENTIAL_READ_REPOSITORY,
  CREDENTIAL_UNIT_OF_WORK,
  EXECUTION_EXISTENCE_CHECK,
  EXECUTION_GRANT_READ_REPOSITORY,
  EXECUTION_GRANT_SERVICE,
  SECRET_STORE,
} from './credentials.tokens.js';
export {
  toPublicCredentialMetadata,
  type ConfiguredCredentialEntry,
  type CreateGrantProviderInput,
  type CredentialDomain,
  type CredentialMetadata,
  type CredentialScope,
  type DeleteCredentialResult,
  type ExecutionGrantBindingRecord,
  type ExecutionGrantRecord,
  type ExecutionGrantSummary,
  type ManagedBy,
  type ManagedWriteResult,
  type ResolvedSecrets,
  type RotateResult,
  type SecretPayload,
  type SecretPayloadKind,
  type StoredCredentialMetadata,
  type StoredSecret,
} from './credentials.types.js';
export {
  createCredentialDtoSchema,
  rotateCredentialDtoSchema,
} from './dto/credentials.dto.js';
export type { ICredentialConfigSync } from './interfaces/credential-config-sync.interface.js';
export type { ICredentialLookup } from './interfaces/credential-lookup.interface.js';
export type {
  ICredentialPurgeOutbox,
  ICredentialPurgeQueue,
} from './interfaces/credential-purge-queue.interface.js';
export type {
  CredentialListScope,
  CredentialPurgeTarget,
  ICredentialReadRepository,
  IExecutionGrantReadRepository,
} from './interfaces/credential-read-repository.interface.js';
export type {
  DeletionReservationResult,
  ICredentialTransaction,
  ICredentialUnitOfWork,
  InsertCredentialMetadataInput,
  SyncConfiguredResult,
} from './interfaces/credential-unit-of-work.interface.js';
export type { IExecutionGrantService } from './interfaces/execution-grant-service.interface.js';
export type {
  IComputeProviderCredentialCheck,
  IExecutionExistenceCheck,
} from './interfaces/external-checks.interface.js';
export type { ISecretStore } from './interfaces/secret-store.interface.js';
export { default as InMemorySecretStore } from './stores/in-memory-secret.store.js';
export { default as OpenBaoSecretStore } from './stores/openbao-secret.store.js';

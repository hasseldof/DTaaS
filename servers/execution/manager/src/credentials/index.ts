export {
  CredentialUnavailableError,
  SecretPayloadInvalidError,
  SecretStoreUnavailableError,
} from './credentials.errors.js';
export {
  COMPUTE_PROVIDER_CREDENTIAL_CHECK,
  CREDENTIAL_BROKER,
  CREDENTIAL_PURGE_QUEUE,
  CREDENTIAL_REPOSITORY,
  EXECUTION_EXISTENCE_CHECK,
  SECRET_STORE,
} from './credentials.tokens.js';
export type {
  ConfiguredCredentialEntry,
  CreateGrantProviderInput,
  CredentialDomain,
  CredentialMetadata,
  CredentialScope,
  DeleteCredentialResult,
  ExecutionGrantBindingRecord,
  ExecutionGrantRecord,
  ExecutionGrantSummary,
  ManagedBy,
  ManagedWriteResult,
  ResolvedSecrets,
  RotateResult,
  SecretPayload,
  SecretPayloadKind,
  StoredCredentialMetadata,
  StoredSecret,
} from './credentials.types.js';
export { default as CredentialsModule } from './credentials.module.js';
export { default as CredentialsService } from './credentials.service.js';
export {
  createCredentialDtoSchema,
  rotateCredentialDtoSchema,
} from './dto/credentials.dto.js';
export type { ICredentialBroker } from './interfaces/credential-broker.interface.js';
export type { ICredentialPurgeQueue } from './interfaces/credential-purge-queue.interface.js';
export type {
  CredentialListScope,
  CredentialPurgeTarget,
  ICredentialRepository,
  ICredentialTx,
  InsertCredentialMetadataInput,
  SyncConfiguredResult,
} from './interfaces/credential-repository.interface.js';
export type {
  IComputeProviderCredentialCheck,
  IExecutionExistenceCheck,
} from './interfaces/external-checks.interface.js';
export type { ISecretStore } from './interfaces/secret-store.interface.js';
export { default as InMemorySecretStore } from './stores/in-memory-secret.store.js';
export { default as OpenBaoSecretStore } from './stores/openbao-secret.store.js';

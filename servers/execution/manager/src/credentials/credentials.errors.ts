import {
  DomainValidationError,
  EntityConflictError,
  EntityNotFoundError,
  TransientInfrastructureError,
} from '../common/errors/domain.error.js';
import type { CredentialDomain } from './credentials.types.js';

export class CredentialAlreadyExistsError extends EntityConflictError {
  constructor(name: string) {
    super(`Credential "${name}" already exists in this scope`);
  }
}

export class CredentialNotFoundError extends EntityNotFoundError {
  constructor(message = 'Credential was not found') {
    super(message);
  }
}

export class ConfiguredCredentialNotFoundError extends EntityNotFoundError {
  constructor(credentialName: string, ownerType: string) {
    super(
      `Configured credential "${credentialName}" was not found in scope "${ownerType}"`,
    );
  }
}

export type CredentialBindingErrorReason =
  'not_found' | 'scope_mismatch' | 'domain_mismatch' | 'host_mismatch';

export class CredentialBindingError extends DomainValidationError {
  readonly reason: CredentialBindingErrorReason;

  constructor(reason: CredentialBindingErrorReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

export class CredentialBindingConflictError extends EntityConflictError {
  constructor(message: string) {
    super(message);
  }
}

export class CredentialPurgeQueueNotConfiguredError extends TransientInfrastructureError {
  constructor(
    message = 'Credential purge queue database URL is not configured',
  ) {
    super(message);
  }
}

export class SecretStoreUnavailableError extends TransientInfrastructureError {
  readonly code = 'secret_store_unreachable' as const;

  constructor(message = 'Credential store is transiently unreachable') {
    super(message);
  }
}

export class SecretWriteConflictError extends EntityConflictError {
  constructor(
    message = 'Credential secret was deleted or changed concurrently',
  ) {
    super(message);
  }
}

export class SecretPayloadInvalidError extends Error {
  readonly code = 'secret_payload_invalid' as const;

  constructor(message = 'Stored secret payload is missing or invalid') {
    super(message);
    this.name = 'SecretPayloadInvalidError';
  }
}

export class CredentialUnavailableError extends Error {
  readonly code:
    'compute_provider_credential_unavailable' | 'credential_unavailable';
  readonly bindingKey: string;
  readonly domain: CredentialDomain;

  constructor(bindingKey: string, domain: CredentialDomain, message: string) {
    super(message);
    this.name = 'CredentialUnavailableError';
    this.bindingKey = bindingKey;
    this.domain = domain;
    this.code =
      domain === 'compute_provider'
        ? 'compute_provider_credential_unavailable'
        : 'credential_unavailable';
  }
}

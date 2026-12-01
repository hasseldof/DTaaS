import type { CredentialDomain } from './credentials.types.js';

export class SecretStoreUnavailableError extends Error {
  readonly code = 'secret_store_unreachable' as const;

  constructor(message = 'Credential store is transiently unreachable') {
    super(message);
    this.name = 'SecretStoreUnavailableError';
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

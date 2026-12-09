import { Injectable } from '@nestjs/common';
import {
  SecretPayloadInvalidError,
  SecretStoreUnavailableError,
  SecretWriteConflictError,
} from '../credentials.errors.js';
import type {
  ManagedWriteResult,
  RotateResult,
  SecretPayload,
  SecretPayloadKind,
  StoredSecret,
} from '../credentials.types.js';
import type { ISecretStore } from '../interfaces/secret-store.interface.js';
import { validateStoredPayload } from './secret-payload.validator.js';

export interface InMemorySecretStoreOptions {
  readonly readOnly?: boolean;
  readonly failUnavailable?: boolean;
}

@Injectable()
export default class InMemorySecretStore implements ISecretStore {
  private readonly entries = new Map<
    string,
    { payload: SecretPayload; version: number }
  >();
  private readonly readOnly: boolean;
  private failUnavailable: boolean;

  readonly createManaged?: (
    credentialId: string,
    payload: SecretPayload,
  ) => Promise<ManagedWriteResult>;
  readonly rotateManaged?: (
    secretRef: string,
    payload: SecretPayload,
  ) => Promise<RotateResult>;
  readonly deleteManaged?: (secretRef: string) => Promise<void>;

  constructor(options: InMemorySecretStoreOptions = {}) {
    this.readOnly = options.readOnly ?? false;
    this.failUnavailable = options.failUnavailable ?? false;

    if (!this.readOnly) {
      this.createManaged = async (credentialId, payload) =>
        this.writeManaged(credentialId, payload);
      this.rotateManaged = async (secretRef, payload) =>
        this.rotateExisting(secretRef, payload);
      this.deleteManaged = async (secretRef) => this.deleteExisting(secretRef);
    }
  }

  setUnavailable(unavailable: boolean): void {
    this.failUnavailable = unavailable;
  }

  seed(secretRef: string, payload: SecretPayload, version = 1): void {
    this.entries.set(secretRef, { payload, version });
  }

  has(secretRef: string): boolean {
    return this.entries.has(secretRef);
  }

  async read(
    secretRef: string,
    expectedKind: SecretPayloadKind,
  ): Promise<StoredSecret> {
    if (this.failUnavailable) {
      throw new SecretStoreUnavailableError();
    }
    const existing = this.entries.get(secretRef);
    if (!existing) {
      throw new SecretPayloadInvalidError(
        `Secret at "${secretRef}" does not exist`,
      );
    }
    return {
      payload: validateStoredPayload(existing.payload, expectedKind),
      version: existing.version,
    };
  }

  async healthCheck(): Promise<boolean> {
    return !this.failUnavailable;
  }

  private async writeManaged(
    credentialId: string,
    payload: SecretPayload,
  ): Promise<ManagedWriteResult> {
    if (this.failUnavailable) {
      throw new SecretStoreUnavailableError();
    }
    const secretRef = `em/managed/${credentialId}`;
    this.entries.set(secretRef, { payload, version: 1 });
    return { secretRef, version: 1 };
  }

  private async rotateExisting(
    secretRef: string,
    payload: SecretPayload,
  ): Promise<RotateResult> {
    if (this.failUnavailable) {
      throw new SecretStoreUnavailableError();
    }
    const existing = this.entries.get(secretRef);
    if (!existing) {
      throw new SecretWriteConflictError('Credential secret no longer exists');
    }
    const nextVersion = existing.version + 1;
    this.entries.set(secretRef, { payload, version: nextVersion });
    return { version: nextVersion };
  }

  private async deleteExisting(secretRef: string): Promise<void> {
    if (this.failUnavailable) {
      throw new SecretStoreUnavailableError();
    }
    this.entries.delete(secretRef);
  }
}

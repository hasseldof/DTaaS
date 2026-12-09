import { readFileSync } from 'node:fs';
import { Injectable } from '@nestjs/common';
import type { OpenBaoSettings } from '../../config/config.types.js';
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

interface KvReadResponse {
  data?: {
    data?: unknown;
    metadata?: {
      version?: number;
      deletion_time?: string;
      destroyed?: boolean;
    };
  };
}

interface KvWriteResponse {
  data?: {
    version?: number;
  };
}

interface KvMetadataResponse {
  data?: {
    current_version?: number;
  };
}

interface AppRoleLoginResponse {
  auth?: {
    client_token?: string;
    lease_duration?: number;
  };
}

function normalizePathSegment(raw: string): string {
  return raw.replace(/^\/+|\/+$/g, '');
}

const CAS_MISMATCH_TEXT = 'check-and-set parameter did not match';

async function isCasMismatch(response: Response): Promise<boolean> {
  if (response.status !== 400) return false;
  const text = await response.text().catch(() => '');
  return text.includes(CAS_MISMATCH_TEXT);
}

async function readJsonBody<T>(response: Response): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch {
    throw new SecretStoreUnavailableError(
      'OpenBao response body could not be read',
    );
  }
}

@Injectable()
export default class OpenBaoSecretStore implements ISecretStore {
  private readonly baseUrl: string;
  private readonly mountPath: string;
  private cachedToken?: string;
  private tokenExpiresAtMs = 0;

  constructor(private readonly settings: OpenBaoSettings) {
    this.baseUrl = (settings.url ?? '').replace(/\/+$/, '');
    this.mountPath = normalizePathSegment(settings.mountPath);
  }

  async read(
    secretRef: string,
    expectedKind: SecretPayloadKind,
  ): Promise<StoredSecret> {
    const ref = normalizePathSegment(secretRef);
    const response = await this.authedRequest(
      `${this.baseUrl}/v1/${this.mountPath}/data/${ref}`,
      { method: 'GET' },
    );

    if (response.status === 404) {
      throw new SecretPayloadInvalidError('Secret was not found in store');
    }
    if (response.status === 429 || response.status >= 500) {
      throw new SecretStoreUnavailableError(
        `OpenBao returned status ${response.status}`,
      );
    }
    if (!response.ok) {
      throw new SecretPayloadInvalidError(
        `OpenBao rejected read with status ${response.status}`,
      );
    }

    const body = await readJsonBody<KvReadResponse>(response);
    const meta = body.data?.metadata;
    if (meta?.destroyed || (meta?.deletion_time && meta.deletion_time !== '')) {
      throw new SecretPayloadInvalidError(
        'Secret version is deleted or destroyed',
      );
    }

    return {
      payload: validateStoredPayload(body.data?.data, expectedKind),
      version: meta?.version,
    };
  }

  async createManaged(
    credentialId: string,
    payload: SecretPayload,
  ): Promise<ManagedWriteResult> {
    const secretRef = `em/managed/${credentialId}`;
    const { version } = await this.writeKv(secretRef, payload);
    return { secretRef, version };
  }

  async rotateManaged(
    secretRef: string,
    payload: SecretPayload,
  ): Promise<RotateResult> {
    const ref = normalizePathSegment(secretRef);
    const currentVersion = await this.readCurrentVersion(ref);
    // A purged secret has no version, and cas=0 would let the write recreate it.
    if (!currentVersion) {
      throw new SecretWriteConflictError('Credential secret no longer exists');
    }
    return this.writeKv(ref, payload, currentVersion);
  }

  async deleteManaged(secretRef: string): Promise<void> {
    const ref = normalizePathSegment(secretRef);
    const response = await this.authedRequest(
      `${this.baseUrl}/v1/${this.mountPath}/metadata/${ref}`,
      { method: 'DELETE' },
    );
    if (response.status === 404 || response.ok) {
      return;
    }
    throw new SecretStoreUnavailableError(
      `OpenBao delete returned status ${response.status}`,
    );
  }

  async healthCheck(): Promise<boolean> {
    if (!this.baseUrl) return false;
    try {
      const response = await fetch(`${this.baseUrl}/v1/sys/health`, {
        signal: AbortSignal.timeout(this.settings.timeoutMs),
      });
      return response.status === 200 || response.status === 429;
    } catch {
      return false;
    }
  }

  private async readCurrentVersion(ref: string): Promise<number | undefined> {
    const response = await this.authedRequest(
      `${this.baseUrl}/v1/${this.mountPath}/metadata/${ref}`,
      { method: 'GET' },
    );
    if (response.status === 404) return undefined;
    if (response.status === 429 || response.status >= 500) {
      throw new SecretStoreUnavailableError(
        `OpenBao metadata read returned status ${response.status}`,
      );
    }
    if (!response.ok) {
      throw new SecretPayloadInvalidError(
        `OpenBao rejected metadata read with status ${response.status}`,
      );
    }
    const body = await readJsonBody<KvMetadataResponse>(response);
    return body.data?.current_version;
  }

  // With cas, the write fails if a purge or another rotation changed the secret after the version read.
  private async writeKv(
    secretRef: string,
    payload: SecretPayload,
    cas?: number,
  ): Promise<RotateResult> {
    const response = await this.authedRequest(
      `${this.baseUrl}/v1/${this.mountPath}/data/${secretRef}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          data: payload,
          ...(cas !== undefined ? { options: { cas } } : {}),
        }),
      },
    );
    if (response.status === 429 || response.status >= 500) {
      throw new SecretStoreUnavailableError(
        `OpenBao write returned status ${response.status}`,
      );
    }
    if (await isCasMismatch(response)) {
      throw new SecretWriteConflictError();
    }
    if (!response.ok) {
      throw new SecretPayloadInvalidError(
        `OpenBao write rejected with status ${response.status}`,
      );
    }
    const body = await readJsonBody<KvWriteResponse>(response);
    return { version: body.data?.version };
  }

  private async authedRequest(
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    if (!this.baseUrl) {
      throw new SecretStoreUnavailableError('OpenBao URL is not configured');
    }
    const token = await this.resolveToken(false);
    const response = await this.rawFetch(url, init, token);
    if (response.status === 403 && this.hasAppRoleConfig()) {
      const refreshed = await this.resolveToken(true);
      return this.rawFetch(url, init, refreshed);
    }
    return response;
  }

  private async rawFetch(
    url: string,
    init: RequestInit,
    token: string,
  ): Promise<Response> {
    try {
      const headers = new Headers(init.headers);
      headers.set('X-Vault-Token', token);
      return await fetch(url, {
        ...init,
        headers,
        signal: AbortSignal.timeout(this.settings.timeoutMs),
      });
    } catch {
      throw new SecretStoreUnavailableError();
    }
  }

  private hasAppRoleConfig(): boolean {
    return Boolean(
      this.settings.roleId &&
      (this.settings.secretIdFile || this.settings.secretId),
    );
  }

  private async resolveToken(forceRefresh: boolean): Promise<string> {
    if (!this.hasAppRoleConfig()) {
      if (!this.settings.token) {
        throw new SecretStoreUnavailableError(
          'OpenBao authentication credentials are not configured',
        );
      }
      return this.settings.token;
    }

    const nowMs = Date.now();
    if (
      !forceRefresh &&
      this.cachedToken !== undefined &&
      nowMs < this.tokenExpiresAtMs
    ) {
      return this.cachedToken;
    }

    const secretId = this.settings.secretIdFile
      ? readFileSync(this.settings.secretIdFile, 'utf8').trim()
      : this.settings.secretId!;

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/v1/auth/approle/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          role_id: this.settings.roleId,
          secret_id: secretId,
        }),
        signal: AbortSignal.timeout(this.settings.timeoutMs),
      });
    } catch {
      throw new SecretStoreUnavailableError();
    }

    if (!response.ok) {
      throw new SecretStoreUnavailableError(
        `OpenBao AppRole login failed with status ${response.status}`,
      );
    }

    const body = await readJsonBody<AppRoleLoginResponse>(response);
    const token = body.auth?.client_token;
    if (!token) {
      throw new SecretStoreUnavailableError(
        'OpenBao AppRole login returned no client_token',
      );
    }
    const leaseSec = Math.max(30, body.auth?.lease_duration ?? 300);
    this.cachedToken = token;
    this.tokenExpiresAtMs = nowMs + (leaseSec - 15) * 1000;
    return token;
  }
}

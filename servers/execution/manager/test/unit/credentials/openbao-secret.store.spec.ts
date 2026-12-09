import { afterEach, describe, expect, it } from '@jest/globals';
import { createServer, type Server } from 'node:http';
import {
  OpenBaoSecretStore,
  SecretPayloadInvalidError,
  SecretStoreUnavailableError,
  SecretWriteConflictError,
} from '../../../src/credentials/index.js';

describe('OpenBaoSecretStore', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (srv) =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
          }),
      ),
    );
  });

  async function startFakeOpenBao(
    handler: (
      method: string,
      url: string,
      headers: Record<string, string | string[] | undefined>,
      body: string,
    ) => { status: number; json?: unknown },
  ): Promise<string> {
    const srv = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const result = handler(
          req.method ?? 'GET',
          req.url ?? '/',
          req.headers,
          Buffer.concat(chunks).toString('utf8'),
        );
        res.statusCode = result.status;
        if (result.json !== undefined) {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(result.json));
          return;
        }
        res.end();
      });
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    servers.push(srv);
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected port');
    return `http://127.0.0.1:${addr.port}`;
  }

  it('authenticates via AppRole, re-logins on 403, and performs KV v2 CRUD', async () => {
    let loginCount = 0;
    let activeToken = 'bao-tok-1';
    let storedData: Record<string, unknown> | null = null;
    let version = 0;

    const url = await startFakeOpenBao((method, path, headers, rawBody) => {
      if (method === 'POST' && path === '/v1/auth/approle/login') {
        loginCount += 1;
        activeToken = `bao-tok-${loginCount}`;
        return {
          status: 200,
          json: { auth: { client_token: activeToken, lease_duration: 300 } },
        };
      }
      if (method === 'GET' && path === '/v1/sys/health') {
        return { status: 200, json: { initialized: true, sealed: false } };
      }
      if (headers['x-vault-token'] !== activeToken) {
        return { status: 403, json: { errors: ['permission denied'] } };
      }
      if (method === 'POST' && path.startsWith('/v1/secret/data/')) {
        const parsed = JSON.parse(rawBody) as { data: Record<string, unknown> };
        storedData = parsed.data;
        version += 1;
        return { status: 200, json: { data: { version } } };
      }
      if (method === 'GET' && path.startsWith('/v1/secret/data/')) {
        if (!storedData) return { status: 404 };
        return {
          status: 200,
          json: {
            data: {
              data: storedData,
              metadata: { version, deletion_time: '', destroyed: false },
            },
          },
        };
      }
      if (method === 'DELETE' && path.startsWith('/v1/secret/metadata/')) {
        if (!storedData) return { status: 404 };
        storedData = null;
        return { status: 204 };
      }
      return { status: 404 };
    });

    const store = new OpenBaoSecretStore({
      url,
      mountPath: 'secret',
      roleId: 'role-1',
      secretId: 'secret-1',
      timeoutMs: 2000,
    });

    expect(await store.healthCheck()).toBe(true);
    const created = await store.createManaged('cred-1', {
      kind: 'token',
      token: 'SECRET-TOKEN-01',
    });
    expect(created).toEqual({ secretRef: 'em/managed/cred-1', version: 1 });
    expect(loginCount).toBe(1);

    // Simulate token revocation on server -> triggers 403 and automatic AppRole re-login
    activeToken = 'revoked-forcing-relogin';
    const read = await store.read(created.secretRef, 'token');
    expect(read.payload).toEqual({ kind: 'token', token: 'SECRET-TOKEN-01' });
    expect(loginCount).toBe(2);

    await store.deleteManaged(created.secretRef);
    await expect(
      store.deleteManaged(created.secretRef),
    ).resolves.toBeUndefined();
  });

  it('maps sealed 503/5xx/unreachable to SecretStoreUnavailableError and 404/deleted/kind mismatch to SecretPayloadInvalidError', async () => {
    let sealed = false;
    const url = await startFakeOpenBao((_method, path) => {
      if (path === '/v1/sys/health') {
        return { status: sealed ? 503 : 200 };
      }
      if (sealed) {
        return { status: 503, json: { errors: ['Vault is sealed'] } };
      }
      if (path.endsWith('/deleted-ver')) {
        return {
          status: 200,
          json: {
            data: {
              data: { kind: 'token', token: 'x' },
              metadata: { version: 1, deletion_time: '2026-12-01T00:00:00Z' },
            },
          },
        };
      }
      return { status: 404 };
    });

    const store = new OpenBaoSecretStore({
      url,
      mountPath: 'secret',
      token: 'dev-root',
      timeoutMs: 2000,
    });

    await expect(store.read('missing', 'token')).rejects.toBeInstanceOf(
      SecretPayloadInvalidError,
    );
    await expect(store.read('deleted-ver', 'token')).rejects.toBeInstanceOf(
      SecretPayloadInvalidError,
    );

    sealed = true;
    expect(await store.healthCheck()).toBe(false);
    await expect(store.read('any', 'token')).rejects.toBeInstanceOf(
      SecretStoreUnavailableError,
    );
  });

  it('maps rate limiting (429) and unreadable response bodies to SecretStoreUnavailableError', async () => {
    let status = 429;
    const url = await startFakeOpenBao((method, path) =>
      method === 'GET' && path.includes('/metadata/')
        ? { status: 200, json: { data: { current_version: 1 } } }
        : { status },
    );
    const store = new OpenBaoSecretStore({
      url,
      mountPath: 'secret',
      token: 'dev-root',
      timeoutMs: 2000,
    });
    const appRoleStore = new OpenBaoSecretStore({
      url,
      mountPath: 'secret',
      roleId: 'role',
      secretId: 'secret-id',
      timeoutMs: 2000,
    });
    const payload = { kind: 'token' as const, token: 'T' };

    await expect(store.read('any', 'token')).rejects.toBeInstanceOf(
      SecretStoreUnavailableError,
    );
    await expect(
      store.rotateManaged('em/managed/c1', payload),
    ).rejects.toBeInstanceOf(SecretStoreUnavailableError);

    status = 200;
    await expect(store.read('any', 'token')).rejects.toBeInstanceOf(
      SecretStoreUnavailableError,
    );
    await expect(
      store.rotateManaged('em/managed/c1', payload),
    ).rejects.toBeInstanceOf(SecretStoreUnavailableError);
    await expect(appRoleStore.read('any', 'token')).rejects.toBeInstanceOf(
      SecretStoreUnavailableError,
    );
  });

  it('rotates with check-and-set so a purge before the write is a conflict, not a recreated secret', async () => {
    let kv: { version: number } | null = { version: 3 };
    let purgeAfterVersionRead = false;
    const casSent: unknown[] = [];
    const url = await startFakeOpenBao((method, path, _headers, rawBody) => {
      if (method === 'GET' && path === '/v1/secret/metadata/em/managed/c1') {
        if (!kv) return { status: 404 };
        const json = { data: { current_version: kv.version } };
        if (purgeAfterVersionRead) kv = null;
        return { status: 200, json };
      }
      if (method === 'POST' && path === '/v1/secret/data/em/managed/c1') {
        const { options } = JSON.parse(rawBody) as {
          options?: { cas?: number };
        };
        casSent.push(options?.cas);
        const current = kv?.version ?? 0;
        if (options?.cas !== undefined && options.cas !== current) {
          return {
            status: 400,
            json: {
              errors: [
                'check-and-set parameter did not match the current version',
              ],
            },
          };
        }
        kv = { version: current + 1 };
        return { status: 200, json: { data: { version: kv.version } } };
      }
      return { status: 404 };
    });
    const store = new OpenBaoSecretStore({
      url,
      mountPath: 'secret',
      token: 'dev-root',
      timeoutMs: 2000,
    });
    const payload = { kind: 'token' as const, token: 'T2' };

    await expect(
      store.rotateManaged('em/managed/c1', payload),
    ).resolves.toEqual({ version: 4 });
    expect(casSent).toEqual([3]);

    purgeAfterVersionRead = true;
    await expect(
      store.rotateManaged('em/managed/c1', payload),
    ).rejects.toBeInstanceOf(SecretWriteConflictError);
    await expect(
      store.rotateManaged('em/managed/c1', payload),
    ).rejects.toBeInstanceOf(SecretWriteConflictError);
    expect(kv).toBeNull();
    expect(casSent).toEqual([3, 4]);
  });
});

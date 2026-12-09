import { PassThrough } from 'node:stream';
import { describe, expect, it, jest } from '@jest/globals';
import Dockerode from 'dockerode';
import type { IConfig } from '../../../src/config/config.interface.js';
import {
  DockerClientFactory,
  DockerComputeProviderAdapter,
} from '../../../src/provider-adapters/index.js';
import {
  getDockerStatusCode,
  toRegistryAuthConfig,
} from '../../../src/provider-adapters/docker/docker-client.factory.js';
import { isDockerUnreachableError } from '../../../src/provider-adapters/docker/docker.adapter.js';
import { mapComputeProviderRow } from '../../../src/provider-registry/repositories/pg-compute-provider.mapper.js';
import { toPublicCredentialMetadata } from '../../../src/credentials/index.js';
import {
  formatIsoTimestamp,
  mapCredentialRow,
} from '../../../src/credentials/repositories/pg-credential.mapper.js';

describe('DockerClientFactory, error helpers & persistence row mappers', () => {
  const cfg = {
    getExecutions: () => ({ observeTimeoutSec: 5 }),
  } as unknown as IConfig;

  it('validates Docker URLs, mTLS credential kinds, and registry auth helpers', () => {
    const factory = new DockerClientFactory(cfg);
    expect(() => factory.createClient({ url: 'not-a-url' })).toThrow(
      /Invalid Docker/,
    );
    expect(() =>
      factory.createClient({ url: 'unix:///var/run/docker.sock' }),
    ).toThrow(/Unsupported Docker URL/);
    expect(() =>
      factory.createClient(
        { url: 'https://docker.example.org:2376' },
        { kind: 'token', token: 'wrong-kind' },
      ),
    ).toThrow(/tls_client_cert/);

    const client = factory.createClient(
      { url: 'https://docker.example.org:2376' },
      { kind: 'tls_client_cert', ca: 'ca', cert: 'cert', key: 'key' },
    );
    expect(client).toBeDefined();

    expect(
      toRegistryAuthConfig('ghcr.io/org/img:1.0', {
        kind: 'basic',
        username: 'u',
        password: 'p',
      }),
    ).toEqual({ username: 'u', password: 'p', serveraddress: 'ghcr.io' });
    expect(
      toRegistryAuthConfig('alpine:3.20', { kind: 'token', token: 'tok' }),
    ).toEqual({
      username: 'oauth2',
      password: 'tok',
      serveraddress: 'docker.io',
    });

    expect(getDockerStatusCode({ statusCode: 503 })).toBe(503);
    expect(isDockerUnreachableError({ statusCode: 502 })).toBe(true);
    expect(isDockerUnreachableError({ cause: { code: 'ETIMEDOUT' } })).toBe(
      true,
    );
    expect(isDockerUnreachableError(new Error('socket hang up'))).toBe(true);
    expect(DockerComputeProviderAdapter).toBeDefined();
  });

  it('passes the abort signal to the Docker archive upload', async () => {
    const controller = new AbortController();
    let uploadOptions: unknown;
    const putArchiveSpy = jest
      .spyOn(
        Dockerode.Container.prototype as unknown as {
          putArchive: (file: unknown, opts: unknown) => Promise<unknown>;
        },
        'putArchive',
      )
      .mockImplementation(async (_file, opts) => {
        uploadOptions = opts;
        return new PassThrough();
      });
    try {
      const client = new DockerClientFactory(cfg).createClient({
        url: 'http://docker.example.org:2375',
      });
      await client
        .getContainer('cid-1')
        .putArchive(new PassThrough(), '/', controller.signal);
      expect(uploadOptions).toEqual({
        path: '/',
        abortSignal: controller.signal,
      });
    } finally {
      putArchiveSpy.mockRestore();
    }
  });

  it('rejects and releases a pull that is aborted while its request is in flight', async () => {
    const controller = new AbortController();
    const stream = new PassThrough();
    const pullSpy = jest
      .spyOn(
        Dockerode.prototype as unknown as {
          pull: (
            image: string,
            opts: unknown,
            callback: (err: unknown, stream?: PassThrough) => void,
          ) => void;
        },
        'pull',
      )
      .mockImplementation((_image, _opts, callback) => {
        controller.abort();
        callback(null, stream);
      });
    try {
      const client = new DockerClientFactory(cfg).createClient({
        url: 'http://docker.example.org:2375',
      });
      await expect(
        client.pullImage('alpine:3.20', undefined, controller.signal),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(stream.destroyed).toBe(true);
    } finally {
      pullSpy.mockRestore();
    }
  });

  it('maps compute_provider and credential_metadata SQL rows', () => {
    const nowIso = '2026-12-04T12:00:00.000Z';
    const prov = mapComputeProviderRow({
      compute_provider_id: 'cp-1',
      name: 'p1',
      display_name: 'P1',
      owner_type: 'platform',
      owner_id: null,
      provider_kind: 'docker',
      os: 'linux',
      arch: 'amd64',
      is_continuous_supported: true,
      max_job_duration_sec: 0,
      priority: 1,
      capabilities: {},
      config: { url: 'http://docker:2375' },
      credential_metadata_id: null,
      managed_by: 'config',
      status: 'ready',
      deleting_at: null,
      created_at: new Date(nowIso),
      updated_at: nowIso as unknown as Date,
    });
    expect(prov.id).toBe('cp-1');

    const cred = mapCredentialRow({
      credential_metadata_id: 'cr-1',
      name: 'pat',
      owner_type: 'user',
      owner_id: 'alice',
      domain: 'asset_store',
      payload_kind: 'token',
      host: 'gitlab.example.org',
      secret_ref: 'users/alice/cr-1',
      secret_version: 2,
      managed_by: 'api',
      deleting_at: null,
      deleted_at: null,
      purged_at: null,
      created_at: new Date(nowIso),
      rotated_at: nowIso as unknown as Date,
    });
    const pub = toPublicCredentialMetadata(cred);
    expect(pub.id).toBe('cr-1');
    expect(formatIsoTimestamp(nowIso)).toBe(nowIso);
    expect(
      (pub as unknown as Record<string, unknown>).secretRef,
    ).toBeUndefined();
  });
});

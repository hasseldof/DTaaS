import { beforeEach, describe, expect, it } from '@jest/globals';
import { AccessPolicy, HttpAuthzMapper } from '../../../src/auth/index.js';
import type { IConfig } from '../../../src/config/config.interface.js';
import type { ICredentialBroker } from '../../../src/credentials/index.js';
import {
  ComputeProvidersService,
  type IExecutionProviderReferenceCheck,
} from '../../../src/provider-registry/index.js';
import InMemoryComputeProviderRepository from '../../support/in-memory-compute-provider.repository.js';

describe('ComputeProvidersService', () => {
  const alice = { sub: 'alice' };
  const bob = { sub: 'bob' };

  let repo: InMemoryComputeProviderRepository;
  let validCreds: Set<string>;
  let activeExecProviders: Set<string>;
  let nowMs: number;
  let onValidateCall: (() => void) | undefined;

  function makeService(): ComputeProvidersService {
    const broker: ICredentialBroker = {
      validateComputeProviderCredential: async (_scope, credId) => {
        if (onValidateCall) onValidateCall();
        if (!validCreds.has(credId)) {
          throw new Error('Credential unavailable');
        }
      },
      resolveConfiguredCredentialId: async (_scope, name) => `resolved-${name}`,
      createGrant: async () => {
        throw new Error('unused');
      },
      resolveForExecution: async () => ({}),
      revokeGrant: async () => {},
    };

    const execCheck: IExecutionProviderReferenceCheck = {
      hasActiveOrUnsettledExecutions: async (id) => activeExecProviders.has(id),
    };

    return new ComputeProvidersService(
      repo,
      broker,
      new AccessPolicy(),
      new HttpAuthzMapper(),
      {
        getProviderRegistry: () => ({
          file: undefined,
          deleteMarkerTtlSec: 30,
        }),
      } as unknown as IConfig,
      { now: () => new Date(nowMs) },
      execCheck,
    );
  }

  beforeEach(() => {
    repo = new InMemoryComputeProviderRepository();
    validCreds = new Set(['0194b8c2-0000-7000-8000-000000000001']);
    activeExecProviders = new Set();
    nowMs = Date.parse('2026-12-02T10:00:00.000Z');
    repo.setNowProvider(() => nowMs);
    onValidateCall = undefined;
  });

  it('rejects root Docker defaultUser and missing GitLab project, and compensates if credential enters deletion mid-create', async () => {
    const service = makeService();

    await expect(
      service.create(alice, {
        name: 'bad-root',
        providerKind: 'docker',
        os: 'linux',
        arch: 'amd64',
        maxJobDurationSec: 0,
        priority: 0,
        capabilities: {},
        config: { url: 'http://docker:2375', defaultUser: '0:0' },
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      service.create(alice, {
        name: 'bad-gl',
        providerKind: 'gitlab',
        os: 'linux',
        arch: 'amd64',
        maxJobDurationSec: 3600,
        priority: 0,
        capabilities: {},
        config: { url: 'https://gitlab.example.org' },
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      service.create(alice, {
        name: 'bad-gl-cont',
        providerKind: 'gitlab',
        os: 'linux',
        arch: 'amd64',
        isContinuousSupported: true,
        maxJobDurationSec: 3600,
        priority: 0,
        capabilities: {},
        config: { url: 'https://gitlab.example.org', project: 'dtaas/runner' },
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      service.create(alice, {
        name: 'bad-unix',
        providerKind: 'docker',
        os: 'linux',
        arch: 'amd64',
        maxJobDurationSec: 0,
        priority: 0,
        capabilities: {},
        config: { url: 'unix:///var/run/docker.sock' },
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Simulate credential entering FR29 deletion between pre-check and post-insert re-check
    let calls = 0;
    onValidateCall = () => {
      calls += 1;
      if (calls === 2) {
        validCreds.delete('0194b8c2-0000-7000-8000-000000000001');
      }
    };
    await expect(
      service.create(alice, {
        name: 'raced-docker',
        providerKind: 'docker',
        os: 'linux',
        arch: 'amd64',
        maxJobDurationSec: 0,
        priority: 0,
        capabilities: {},
        config: { url: 'https://docker.example.org:2376' },
        credentialMetadataId: '0194b8c2-0000-7000-8000-000000000001',
      }),
    ).rejects.toMatchObject({ status: 409 });

    expect(
      await repo.findByName('user', 'alice', 'raced-docker'),
    ).toBeUndefined();
  });

  it('enforces FR28 delete guard (active/unsettled execution, expired marker takeover) and NF6 isolation', async () => {
    const service = makeService();
    const created = await service.create(alice, {
      name: 'alice-docker',
      providerKind: 'docker',
      os: 'linux',
      arch: 'amd64',
      maxJobDurationSec: 0,
      priority: 0,
      capabilities: {},
      config: { url: 'http://docker:2375' },
    });

    expect(created.config).toEqual({
      url: 'http://docker:2375',
      defaultUser: '1000:1000',
    });

    // Bob gets 404 anti-enumeration
    await expect(service.getById(bob, created.id)).rejects.toMatchObject({
      status: 404,
    });
    await expect(service.delete(bob, created.id)).rejects.toMatchObject({
      status: 404,
    });

    // Active/unsettled execution blocks delete with 409 and clears marker
    activeExecProviders.add(created.id);
    await expect(service.delete(alice, created.id)).rejects.toMatchObject({
      status: 409,
    });
    expect(await service.isActive(created.id)).toBe(true);

    // Expired marker takeover causes fenced deleteById to fail with 409
    activeExecProviders.delete(created.id);
    const racingService = new ComputeProvidersService(
      repo,
      {
        validateComputeProviderCredential: async () => {},
        resolveConfiguredCredentialId: async () => '',
        createGrant: async () => {
          throw new Error('unused');
        },
        resolveForExecution: async () => ({}),
        revokeGrant: async () => {},
      },
      new AccessPolicy(),
      new HttpAuthzMapper(),
      {
        getProviderRegistry: () => ({
          file: undefined,
          deleteMarkerTtlSec: 30,
        }),
      } as unknown as IConfig,
      { now: () => new Date(nowMs) },
      {
        hasActiveOrUnsettledExecutions: async (id) => {
          nowMs += 31_000;
          await repo.markDeleting(id, 30);
          return false;
        },
      },
    );
    await expect(racingService.delete(alice, created.id)).rejects.toMatchObject(
      {
        status: 409,
      },
    );

    // Clean delete once marker expires and no execution depends on provider
    nowMs += 31_000;
    await expect(service.delete(alice, created.id)).resolves.toBeUndefined();
    expect(await repo.findById(created.id)).toBeUndefined();
  });
});

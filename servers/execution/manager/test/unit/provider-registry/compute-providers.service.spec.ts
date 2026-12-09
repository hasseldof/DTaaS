import { beforeEach, describe, expect, it } from '@jest/globals';
import type { Provider } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  AccessPolicy,
  AUTHORIZATION_POLICY,
  HttpAuthzMapper,
} from '../../../src/auth/index.js';
import { CLOCK_TOKEN } from '../../../src/common/utils/clock.js';
import {
  CONFIG_SERVICE,
  type IConfig,
} from '../../../src/config/config.interface.js';
import {
  CREDENTIAL_LOOKUP,
  type ICredentialLookup,
} from '../../../src/credentials/index.js';
import {
  COMPUTE_PROVIDER_REPOSITORY,
  ComputeProvidersService,
  EXECUTION_PROVIDER_REFERENCE_CHECK,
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

  function makeService(
    customExecCheck?: IExecutionProviderReferenceCheck,
  ): ComputeProvidersService {
    const credentialLookup: ICredentialLookup = {
      validateComputeProviderCredential: async (_scope, credId) => {
        if (onValidateCall) onValidateCall();
        if (!validCreds.has(credId)) {
          throw new Error('Credential unavailable');
        }
      },
      resolveConfiguredCredentialId: async (_scope, name) => `resolved-${name}`,
    };

    const execCheck: IExecutionProviderReferenceCheck = {
      hasActiveOrUnsettledExecutions: async (id) => activeExecProviders.has(id),
    };

    return new ComputeProvidersService(
      repo,
      credentialLookup,
      new AccessPolicy(),
      new HttpAuthzMapper(),
      {
        getProviderRegistry: () => ({
          file: undefined,
          deleteMarkerTtlSec: 30,
        }),
      } as unknown as IConfig,
      { now: () => new Date(nowMs) },
      customExecCheck ?? execCheck,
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

  it('cannot be wired without the execution reference check, so the delete guard is never skipped', async () => {
    const providers: Provider[] = [
      ComputeProvidersService,
      HttpAuthzMapper,
      { provide: COMPUTE_PROVIDER_REPOSITORY, useValue: repo },
      { provide: CREDENTIAL_LOOKUP, useValue: {} },
      { provide: AUTHORIZATION_POLICY, useValue: new AccessPolicy() },
      { provide: CONFIG_SERVICE, useValue: {} },
      { provide: CLOCK_TOKEN, useValue: { now: () => new Date(nowMs) } },
    ];

    await expect(
      Test.createTestingModule({ providers }).compile(),
    ).rejects.toThrow(/EXECUTION_PROVIDER_REFERENCE_CHECK/);
    const wired = await Test.createTestingModule({
      providers: [
        ...providers,
        {
          provide: EXECUTION_PROVIDER_REFERENCE_CHECK,
          useValue: { hasActiveOrUnsettledExecutions: async () => false },
        },
      ],
    }).compile();
    expect(wired.get(ComputeProvidersService)).toBeInstanceOf(
      ComputeProvidersService,
    );
  });

  it('rejects Docker and GitLab URLs with embedded credentials without echoing them', async () => {
    const service = makeService();
    const common = {
      os: 'linux',
      arch: 'amd64',
      maxJobDurationSec: 3600,
      priority: 0,
      capabilities: {},
    };
    const attempts = [
      service.create(alice, {
        ...common,
        name: 'cred-docker',
        providerKind: 'docker',
        config: { url: 'https://ops:SECRET@docker.example.org:2376' },
      }),
      service.create(alice, {
        ...common,
        name: 'cred-gitlab',
        providerKind: 'gitlab',
        config: {
          url: 'https://oauth2:glpat-SECRET@gitlab.example.org',
          project: 'dtaas/runner',
        },
      }),
    ];

    for (const attempt of attempts) {
      const error = await attempt.catch((e: unknown) => e as Error);
      expect(error).toMatchObject({
        status: 400,
        message: expect.stringContaining('embedded credentials'),
      });
      expect((error as Error).message).not.toContain('SECRET');
    }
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

  it('clears the deletion marker when the execution reference check throws', async () => {
    const failure = new Error('executions database unavailable');
    const service = makeService({
      hasActiveOrUnsettledExecutions: async () => {
        throw failure;
      },
    });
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

    await expect(service.delete(alice, created.id)).rejects.toBe(failure);
    expect((await repo.findById(created.id))?.deletingAt).toBeNull();
  });
});

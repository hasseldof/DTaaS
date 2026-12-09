import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { AccessPolicy, HttpAuthzMapper } from '../../../src/auth/index.js';
import BootstrapSyncService from '../../../src/bootstrap/bootstrap-sync.service.js';
import {
  CONFIG_SERVICE,
  type IConfig,
} from '../../../src/config/config.interface.js';
import CredentialLookupService from '../../../src/credentials/credential-lookup.service.js';
import CredentialsService from '../../../src/credentials/credentials.service.js';
import {
  CREDENTIAL_CONFIG_SYNC,
  InMemorySecretStore,
} from '../../../src/credentials/index.js';
import {
  COMPUTE_PROVIDER_CONFIG_SYNC,
  ComputeProvidersService,
  type IComputeProviderConfigSync,
} from '../../../src/provider-registry/index.js';
import InMemoryComputeProviderRepository from '../../support/in-memory-compute-provider.repository.js';
import InMemoryCredentialRepository, {
  InMemoryCredentialUnitOfWork,
  InMemoryExecutionGrantRepository,
} from '../../support/in-memory-credential.repository.js';
import InMemoryCredentialPurgeQueue from '../../support/in-memory-credential-purge.queue.js';

describe('BootstrapSyncService (2-phase YAML boot sync)', () => {
  it('is wired through the provider config-sync port, not the provider service class', async () => {
    const calls: string[] = [];
    const providerConfigSync: IComputeProviderConfigSync = {
      disableByDeletedCredentials: async (ids) => {
        calls.push(`disable:${ids.join(',')}`);
        return ids.length;
      },
      syncConfiguredProviders: async () => {
        calls.push('sync-providers');
      },
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        BootstrapSyncService,
        {
          provide: CREDENTIAL_CONFIG_SYNC,
          useValue: { syncConfiguredCredentials: async () => ['cred-1'] },
        },
        { provide: COMPUTE_PROVIDER_CONFIG_SYNC, useValue: providerConfigSync },
        {
          provide: CONFIG_SERVICE,
          useValue: {
            getCredentials: () => ({ file: 'platform-credentials.yaml' }),
            getProviderRegistry: () => ({
              file: 'platform-compute-providers.yaml',
            }),
          },
        },
      ],
    }).compile();

    await moduleRef.get(BootstrapSyncService).runSync();
    expect(calls).toEqual(['disable:cred-1', 'sync-providers']);
  });

  it('syncs credentials before providers, disables providers on removed creds, and fails fast on missing credentialName', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'execms-boot-'));
    try {
      const credsFile = path.join(dir, 'platform-credentials.yaml');
      const providersFile = path.join(dir, 'platform-compute-providers.yaml');

      writeFileSync(
        credsFile,
        [
          'credentials:',
          '  - name: shared-gitlab-token',
          '    ownerType: platform',
          '    domain: compute_provider',
          '    payloadKind: token',
          '    host: gitlab.example.org',
          '    secretRef: compute-providers/shared-gitlab/api-token',
        ].join('\n'),
        'utf8',
      );
      writeFileSync(
        providersFile,
        [
          'computeProviders:',
          '  - name: platform-gitlab',
          '    displayName: Platform GitLab',
          '    providerKind: gitlab',
          '    os: linux',
          '    arch: amd64',
          '    isContinuousSupported: false',
          '    maxJobDurationSec: 3600',
          '    credentialName: shared-gitlab-token',
          '    config:',
          '      url: https://gitlab.example.org',
          '      project: dtaas/execms-runner',
        ].join('\n'),
        'utf8',
      );

      const clock = { now: () => new Date('2026-12-02T14:00:00.000Z') };
      const config = {
        getCredentials: () => ({
          storeKind: 'memory',
          file: credsFile,
          openbao: { mountPath: 'secret', timeoutMs: 5000 },
          orphanGrantGraceSec: 300,
          orphanGrantPollSec: 60,
          deleteMarkerTtlSec: 30,
        }),
        getProviderRegistry: () => ({
          file: providersFile,
          deleteMarkerTtlSec: 30,
        }),
      } as unknown as IConfig;

      const credRepo = new InMemoryCredentialRepository();
      const grantsRepo = new InMemoryExecutionGrantRepository();
      const credUow = new InMemoryCredentialUnitOfWork(
        credRepo,
        grantsRepo,
        new InMemoryCredentialPurgeQueue(),
      );
      const provRepo = new InMemoryComputeProviderRepository();
      const store = new InMemorySecretStore();
      const authz = new AccessPolicy();
      const mapper = new HttpAuthzMapper();

      const credsService = new CredentialsService(
        credRepo,
        credUow,
        store,
        authz,
        mapper,
        config,
        clock,
        { isCredentialReferenced: async () => false },
      );
      const credentialLookup = new CredentialLookupService(credRepo);
      const providersService = new ComputeProvidersService(
        provRepo,
        credentialLookup,
        authz,
        mapper,
        config,
        clock,
        { hasActiveOrUnsettledExecutions: async () => false },
      );

      const boot = new BootstrapSyncService(
        credsService,
        providersService,
        config,
      );
      await boot.onApplicationBootstrap();

      const synced = await provRepo.findByName(
        'platform',
        null,
        'platform-gitlab',
      );
      expect(synced?.status).toBe('ready');
      expect(synced?.credentialMetadataId).toBeTruthy();

      // Remove credential from credentials YAML while provider still references it -> fail boot fast!
      writeFileSync(credsFile, 'credentials: []\n', 'utf8');
      await expect(boot.runSync()).rejects.toThrow(/shared-gitlab-token/);

      // Provider referencing the removed credential was disabled synchronously before Step 2
      const afterRemove = await provRepo.findByName(
        'platform',
        null,
        'platform-gitlab',
      );
      expect(afterRemove?.status).toBe('disabled');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails boot fast when a configured file is missing, skips unconfigured phases, and disables removed config providers with active executions (FR28)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'execms-boot-guard-'));
    try {
      const providersFile = path.join(dir, 'platform-compute-providers.yaml');
      writeFileSync(
        providersFile,
        [
          'computeProviders:',
          '  - name: platform-docker-a',
          '    displayName: Platform Docker A',
          '    providerKind: docker',
          '    os: linux',
          '    arch: amd64',
          '    isContinuousSupported: true',
          '    maxJobDurationSec: 0',
          '    config:',
          '      url: http://docker:2375',
        ].join('\n'),
        'utf8',
      );

      const clock = { now: () => new Date('2026-12-02T14:00:00.000Z') };
      let credsFile: string | undefined = undefined;
      let provFile: string | undefined = providersFile;
      const activeProviders = new Set<string>();

      const config = {
        getCredentials: () => ({
          storeKind: 'memory',
          file: credsFile,
          openbao: { mountPath: 'secret', timeoutMs: 5000 },
          orphanGrantGraceSec: 300,
          orphanGrantPollSec: 60,
          deleteMarkerTtlSec: 30,
        }),
        getProviderRegistry: () => ({
          file: provFile,
          deleteMarkerTtlSec: 30,
        }),
      } as unknown as IConfig;

      const credRepo = new InMemoryCredentialRepository();
      const grantsRepo = new InMemoryExecutionGrantRepository();
      const credUow = new InMemoryCredentialUnitOfWork(
        credRepo,
        grantsRepo,
        new InMemoryCredentialPurgeQueue(),
      );
      const provRepo = new InMemoryComputeProviderRepository();
      const store = new InMemorySecretStore();
      const authz = new AccessPolicy();
      const mapper = new HttpAuthzMapper();

      const credsService = new CredentialsService(
        credRepo,
        credUow,
        store,
        authz,
        mapper,
        config,
        clock,
        { isCredentialReferenced: async () => false },
      );
      const credentialLookup = new CredentialLookupService(credRepo);
      const providersService = new ComputeProvidersService(
        provRepo,
        credentialLookup,
        authz,
        mapper,
        config,
        clock,
        {
          hasActiveOrUnsettledExecutions: async (id) => activeProviders.has(id),
        },
      );
      const boot = new BootstrapSyncService(
        credsService,
        providersService,
        config,
      );

      // Sync providers only (credentials file unset) -> succeeds without wiping credentials
      await boot.runSync();
      const synced = await provRepo.findByName(
        'platform',
        null,
        'platform-docker-a',
      );
      expect(synced?.status).toBe('ready');

      // Remove provider from YAML while an execution is active -> disabled, NOT deleted (FR28)
      activeProviders.add(synced!.id);
      writeFileSync(providersFile, 'computeProviders: []\n', 'utf8');
      await boot.runSync();
      const protectedProvider = await provRepo.findById(synced!.id);
      expect(protectedProvider?.status).toBe('disabled');

      // Once execution settles, next sync removes the stale config provider
      activeProviders.delete(synced!.id);
      await boot.runSync();
      expect(await provRepo.findById(synced!.id)).toBeUndefined();

      // Configured file path that does not exist must fail boot fast instead of wiping DB
      credsFile = path.join(dir, 'does-not-exist-creds.yaml');
      await expect(boot.runSync()).rejects.toThrow(/not found/i);

      credsFile = undefined;
      provFile = path.join(dir, 'does-not-exist-providers.yaml');
      await expect(boot.runSync()).rejects.toThrow(/not found/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

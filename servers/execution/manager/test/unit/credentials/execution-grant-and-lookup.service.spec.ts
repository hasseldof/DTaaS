import { beforeEach, describe, expect, it } from '@jest/globals';
import { AccessPolicy } from '../../../src/auth/index.js';
import { EntityForbiddenError } from '../../../src/common/errors/domain.error.js';
import type { IConfig } from '../../../src/config/config.interface.js';
import CredentialLookupService from '../../../src/credentials/credential-lookup.service.js';
import ExecutionGrantService from '../../../src/credentials/execution-grant.service.js';
import {
  ConfiguredCredentialNotFoundError,
  CredentialBindingConflictError,
  CredentialBindingError,
  CredentialUnavailableError,
  type IExecutionExistenceCheck,
  InMemorySecretStore,
  SecretStoreUnavailableError,
} from '../../../src/credentials/index.js';
import OrphanGrantScheduler from '../../../src/credentials/orphan-grant.scheduler.js';
import { DtConfigurationInterpreter } from '../../../src/dt-configuration/index.js';
import InMemoryCredentialRepository, {
  InMemoryCredentialUnitOfWork,
  InMemoryExecutionGrantRepository,
} from '../../support/in-memory-credential.repository.js';

describe('ExecutionGrantService, CredentialLookupService & OrphanGrantScheduler', () => {
  const alice = { sub: 'alice' };
  const interpreter = new DtConfigurationInterpreter();

  let repo: InMemoryCredentialRepository;
  let grantsRepo: InMemoryExecutionGrantRepository;
  let uow: InMemoryCredentialUnitOfWork;
  let store: InMemorySecretStore;
  let grantService: ExecutionGrantService;
  let lookupService: CredentialLookupService;
  let nowMs: number;

  beforeEach(async () => {
    repo = new InMemoryCredentialRepository();
    grantsRepo = new InMemoryExecutionGrantRepository();
    uow = new InMemoryCredentialUnitOfWork(repo, grantsRepo);
    store = new InMemorySecretStore();
    nowMs = Date.parse('2026-12-01T12:00:00.000Z');
    repo.setNowProvider(() => nowMs);
    grantService = new ExecutionGrantService(
      repo,
      grantsRepo,
      uow,
      store,
      new AccessPolicy(),
      { now: () => new Date(nowMs) },
    );
    lookupService = new CredentialLookupService(repo);

    await repo.create({
      id: '0194b8c2-0000-7000-8000-000000000001',
      name: 'alice-docker-cert',
      ownerType: 'user',
      ownerId: 'alice',
      domain: 'compute_provider',
      payloadKind: 'tls_client_cert',
      host: null,
      secretRef: 'em/managed/cp-1',
      secretVersion: 1,
      managedBy: 'api',
      createdAt: new Date(nowMs),
    });
    await repo.create({
      id: '0194b8c2-0000-7000-8000-000000000002',
      name: 'alice-git',
      ownerType: 'user',
      ownerId: 'alice',
      domain: 'asset_store',
      payloadKind: 'token',
      host: 'gitlab.example.org',
      secretRef: 'em/managed/git-1',
      secretVersion: 1,
      managedBy: 'api',
      createdAt: new Date(nowMs),
    });
    await repo.create({
      id: '0194b8c2-0000-7000-8000-000000000003',
      name: 'alice-influx',
      ownerType: 'user',
      ownerId: 'alice',
      domain: 'external_service',
      payloadKind: 'token',
      host: null,
      secretRef: 'em/managed/influx-1',
      secretVersion: 1,
      managedBy: 'api',
      createdAt: new Date(nowMs),
    });

    store.seed('em/managed/cp-1', {
      kind: 'tls_client_cert',
      cert: 'CERT-DATA',
      key: 'KEY-DATA-SECRET',
    });
    store.seed('em/managed/git-1', {
      kind: 'token',
      token: 'SECRET-ALICE-GIT-01',
    });
    store.seed('em/managed/influx-1', {
      kind: 'token',
      token: 'SECRET-ALICE-INFLUX-01',
    });
  });

  it('creates execution grants and resolves only requested binding keys (NF9)', async () => {
    const cfg = interpreter.interpret(`
---
schema: dtaas/dt/manifest/v1alpha1
id: dt-1
mode: one_off
workingDir: /dt
lifecycle:
  execute: ["/bin/sh", "/dt/run.sh"]
---
schema: dtaas/dt/asset/v1alpha1
name: dt-files
mode: stage
targetPath: /dt
source:
  type: git
  uri: https://GitLab.Example.ORG:443/alice/dt.git
  credentialRef: { scope: user, name: alice-git }
---
schema: dtaas/dt/infrastructure/v1alpha1
image: alpine:3.21
---
schema: dtaas/dt/external-service/v1alpha1
name: tsdb
endpoint: https://influx.example.org:8086
credentialRef: { scope: user, name: alice-influx }
`);

    const summary = await grantService.createGrant('exec-100', alice, cfg, {
      computeProviderId: 'cp-1',
      ownerType: 'user',
      ownerId: 'alice',
      credentialMetadataId: '0194b8c2-0000-7000-8000-000000000001',
    });
    expect(summary.bindingKeys).toEqual([
      'compute_provider',
      'staged:dt-files',
      'external_service:tsdb',
    ]);

    // ObserveTask asks ONLY for compute_provider -> never sees asset_store or external_service secrets
    const obsSecrets = await grantService.resolveForExecution('exec-100', [
      'compute_provider',
    ]);
    expect(Object.keys(obsSecrets)).toEqual(['compute_provider']);

    // Rotating secret in store is picked up on subsequent reads
    store.seed(
      'em/managed/cp-1',
      { kind: 'tls_client_cert', cert: 'CERT-2', key: 'KEY-2-SECRET' },
      2,
    );
    const updatedObs = await grantService.resolveForExecution('exec-100', [
      'compute_provider',
    ]);
    expect(updatedObs.compute_provider).toMatchObject({ cert: 'CERT-2' });
  });

  it('blocks binding compute_provider credentials in DT YAML (NF9), rejects mismatched hosts, and raises conflict on deleting/unavailable provider creds', async () => {
    const directCpRefCfg = interpreter.interpret([
      {
        schema: 'dtaas/dt/manifest/v1alpha1',
        id: 'dt-bad',
        mode: 'one_off',
        lifecycle: { execute: ['echo', 'ok'] },
      },
      {
        schema: 'dtaas/dt/infrastructure/v1alpha1',
        image: 'alpine:3.21',
      },
      {
        schema: 'dtaas/dt/external-service/v1alpha1',
        name: 'sneaky',
        endpoint: 'https://x.example.org',
        credentialRef: { scope: 'user', name: 'alice-docker-cert' },
      },
    ]);

    await expect(
      grantService.createGrant('exec-bad-1', alice, directCpRefCfg, {
        computeProviderId: 'cp-1',
        ownerType: 'user',
        ownerId: 'alice',
        credentialMetadataId: null,
      }),
    ).rejects.toBeInstanceOf(EntityForbiddenError);

    const wrongHostCfg = interpreter.interpret([
      {
        schema: 'dtaas/dt/manifest/v1alpha1',
        id: 'dt-wrong-host',
        mode: 'one_off',
        lifecycle: { execute: ['echo', 'ok'] },
      },
      {
        schema: 'dtaas/dt/asset/v1alpha1',
        name: 'dt',
        mode: 'stage',
        targetPath: '/dt',
        source: {
          type: 'git',
          uri: 'https://github.com/org/repo.git',
          credentialRef: { scope: 'user', name: 'alice-git' },
        },
      },
      {
        schema: 'dtaas/dt/infrastructure/v1alpha1',
        image: 'alpine:3.21',
      },
    ]);

    await expect(
      grantService.createGrant('exec-bad-2', alice, wrongHostCfg, {
        computeProviderId: 'cp-1',
        ownerType: 'user',
        ownerId: 'alice',
        credentialMetadataId: null,
      }),
    ).rejects.toBeInstanceOf(CredentialBindingError);

    const simpleCfg = interpreter.interpret([
      {
        schema: 'dtaas/dt/manifest/v1alpha1',
        id: 'dt-simple',
        mode: 'one_off',
        lifecycle: { execute: ['echo', 'ok'] },
      },
      {
        schema: 'dtaas/dt/infrastructure/v1alpha1',
        image: 'alpine:3.21',
      },
    ]);

    await expect(
      grantService.createGrant('exec-bad-3', alice, simpleCfg, {
        computeProviderId: 'cp-1',
        ownerType: 'user',
        ownerId: 'alice',
        credentialMetadataId: '0194b8c2-0000-7000-8000-999999999999',
      }),
    ).rejects.toBeInstanceOf(CredentialBindingConflictError);

    await uow.run(({ credentials }) =>
      credentials.acquireDeletionReservation(
        '0194b8c2-0000-7000-8000-000000000001',
        30,
      ),
    );
    await expect(
      grantService.createGrant('exec-bad-4', alice, simpleCfg, {
        computeProviderId: 'cp-1',
        ownerType: 'user',
        ownerId: 'alice',
        credentialMetadataId: '0194b8c2-0000-7000-8000-000000000001',
      }),
    ).rejects.toBeInstanceOf(CredentialBindingConflictError);
  });

  it('validates compute provider credentials and resolves configured credential names via CredentialLookupService', async () => {
    await expect(
      lookupService.validateComputeProviderCredential(
        { ownerType: 'user', ownerId: 'alice' },
        '0194b8c2-0000-7000-8000-000000000001',
      ),
    ).resolves.toBeUndefined();

    await expect(
      lookupService.validateComputeProviderCredential(
        { ownerType: 'user', ownerId: 'alice' },
        '0194b8c2-0000-7000-8000-000000000002',
      ),
    ).rejects.toMatchObject({ reason: 'domain_mismatch' });

    await expect(
      lookupService.validateComputeProviderCredential(
        { ownerType: 'user', ownerId: 'bob' },
        '0194b8c2-0000-7000-8000-000000000001',
      ),
    ).rejects.toMatchObject({ reason: 'scope_mismatch' });

    await expect(
      lookupService.resolveConfiguredCredentialId(
        { ownerType: 'platform', ownerId: null },
        'missing-cred',
      ),
    ).rejects.toBeInstanceOf(ConfiguredCredentialNotFoundError);
  });

  it('propagates SecretStoreUnavailableError (NF15) and maps missing/revoked grants to CredentialUnavailableError', async () => {
    const cfg = interpreter.interpret([
      {
        schema: 'dtaas/dt/manifest/v1alpha1',
        id: 'dt-ok',
        mode: 'one_off',
        lifecycle: { execute: ['echo', 'ok'] },
      },
      {
        schema: 'dtaas/dt/infrastructure/v1alpha1',
        image: 'alpine:3.21',
      },
    ]);

    await grantService.createGrant('exec-err', alice, cfg, {
      computeProviderId: 'cp-1',
      ownerType: 'user',
      ownerId: 'alice',
      credentialMetadataId: '0194b8c2-0000-7000-8000-000000000001',
    });

    store.setUnavailable(true);
    await expect(
      grantService.resolveForExecution('exec-err', ['compute_provider']),
    ).rejects.toBeInstanceOf(SecretStoreUnavailableError);

    store.setUnavailable(false);
    await grantService.revokeGrant('exec-err');
    await expect(
      grantService.resolveForExecution('exec-err', ['compute_provider']),
    ).rejects.toMatchObject({
      name: 'CredentialUnavailableError',
      code: 'compute_provider_credential_unavailable',
    });

    await expect(
      grantService.resolveForExecution('exec-missing', ['external_service:db']),
    ).rejects.toBeInstanceOf(CredentialUnavailableError);
  });

  it('reaps aged orphaned grants without corresponding execution rows', async () => {
    const cfg = interpreter.interpret([
      {
        schema: 'dtaas/dt/manifest/v1alpha1',
        id: 'dt-orphan',
        mode: 'one_off',
        lifecycle: { execute: ['echo'] },
      },
      {
        schema: 'dtaas/dt/infrastructure/v1alpha1',
        image: 'alpine:3.21',
      },
    ]);

    await grantService.createGrant('exec-orphan', alice, cfg, {
      computeProviderId: 'cp-1',
      ownerType: 'user',
      ownerId: 'alice',
      credentialMetadataId: null,
    });
    await grantService.createGrant('exec-live', alice, cfg, {
      computeProviderId: 'cp-1',
      ownerType: 'user',
      ownerId: 'alice',
      credentialMetadataId: null,
    });

    nowMs += 301_000;
    const existCheck: IExecutionExistenceCheck = {
      exists: async (id) => id === 'exec-live',
    };
    const scheduler = new OrphanGrantScheduler(
      grantsRepo,
      grantService,
      {
        getCredentials: () => ({
          storeKind: 'memory',
          openbao: { mountPath: 'secret', timeoutMs: 5000 },
          orphanGrantGraceSec: 300,
          orphanGrantPollSec: 60,
        }),
      } as unknown as IConfig,
      { now: () => new Date(nowMs) },
      existCheck,
    );

    await expect(scheduler.sweepOrphanedGrants()).resolves.toBe(1);
    expect(
      (await grantsRepo.findByExecutionId('exec-orphan'))?.revokedAt,
    ).not.toBeNull();
    expect(
      (await grantsRepo.findByExecutionId('exec-live'))?.revokedAt,
    ).toBeNull();
  });
});

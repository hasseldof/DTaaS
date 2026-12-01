import { beforeEach, describe, expect, it } from '@jest/globals';
import { AccessPolicy, HttpAuthzMapper } from '../../../src/auth/index.js';
import type { IConfig } from '../../../src/config/config.interface.js';
import {
  CredentialUnavailableError,
  type IExecutionExistenceCheck,
  InMemorySecretStore,
  SecretStoreUnavailableError,
} from '../../../src/credentials/index.js';
import CredentialBrokerService from '../../../src/credentials/credential-broker.service.js';
import OrphanGrantReaper from '../../../src/credentials/orphan-grant.reaper.js';
import { DtConfigurationInterpreter } from '../../../src/dt-configuration/index.js';
import InMemoryCredentialRepository from '../../support/in-memory-credential.repository.js';

describe('CredentialBrokerService & OrphanGrantReaper', () => {
  const alice = { sub: 'alice' };
  const interpreter = new DtConfigurationInterpreter();

  let repo: InMemoryCredentialRepository;
  let store: InMemorySecretStore;
  let broker: CredentialBrokerService;
  let nowMs: number;

  beforeEach(async () => {
    repo = new InMemoryCredentialRepository();
    store = new InMemorySecretStore();
    nowMs = Date.parse('2026-12-01T12:00:00.000Z');
    repo.setNowProvider(() => nowMs);
    broker = new CredentialBrokerService(
      repo,
      store,
      new AccessPolicy(),
      new HttpAuthzMapper(),
      { now: () => new Date(nowMs) },
    );

    await repo.withTransaction(async (tx) => {
      await repo.insertMetadata(tx, {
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
      await repo.insertMetadata(tx, {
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
      await repo.insertMetadata(tx, {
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
schemaVersion: "0.1-alpha"
metadata:
  dtId: dt-1
assets:
  lifecycle:
    execute: ["/bin/sh", "/dt/run.sh"]
  items:
    - name: dt-files
      assetType: dt
      mode: stage
      mountPath: /dt
      store:
        type: git
        uri: https://GitLab.Example.ORG:443/alice/dt.git
      credentialRef: { scope: user, name: alice-git }
infrastructure:
  platform: DOCKER
  mode: ONE_OFF
  runtimeImage: alpine:3.21
externalServices:
  - alias: tsdb
    serviceType: influxdb
    endpoint: https://influx.example.org:8086
    credentialRef: { scope: user, name: alice-influx }
`);

    const summary = await broker.createGrant('exec-100', alice, cfg, {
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
    const obsSecrets = await broker.resolveForExecution('exec-100', [
      'compute_provider',
    ]);
    expect(Object.keys(obsSecrets)).toEqual(['compute_provider']);

    // Rotating secret in store is picked up on subsequent reads
    store.seed(
      'em/managed/cp-1',
      { kind: 'tls_client_cert', cert: 'CERT-2', key: 'KEY-2-SECRET' },
      2,
    );
    const updatedObs = await broker.resolveForExecution('exec-100', [
      'compute_provider',
    ]);
    expect(updatedObs.compute_provider).toMatchObject({ cert: 'CERT-2' });
  });

  it('blocks binding compute_provider credentials in DT YAML (NF9) and rejects mismatched hosts', async () => {
    const directCpRefCfg = interpreter.interpret({
      schemaVersion: '0.1-alpha',
      metadata: { dtId: 'dt-bad' },
      assets: { lifecycle: { execute: ['echo', 'ok'] } },
      infrastructure: {
        platform: 'DOCKER',
        mode: 'ONE_OFF',
        runtimeImage: 'alpine:3.21',
      },
      externalServices: [
        {
          alias: 'sneaky',
          serviceType: 'custom',
          endpoint: 'https://x.example.org',
          credentialRef: { scope: 'user', name: 'alice-docker-cert' },
        },
      ],
    });

    await expect(
      broker.createGrant('exec-bad-1', alice, directCpRefCfg, {
        computeProviderId: 'cp-1',
        ownerType: 'user',
        ownerId: 'alice',
        credentialMetadataId: null,
      }),
    ).rejects.toMatchObject({ status: 403 });

    const wrongHostCfg = interpreter.interpret({
      schemaVersion: '0.1-alpha',
      metadata: { dtId: 'dt-wrong-host' },
      assets: {
        lifecycle: { execute: ['echo', 'ok'] },
        items: [
          {
            name: 'dt',
            assetType: 'dt',
            mode: 'stage',
            mountPath: '/dt',
            store: { type: 'git', uri: 'https://github.com/org/repo.git' },
            credentialRef: { scope: 'user', name: 'alice-git' },
          },
        ],
      },
      infrastructure: {
        platform: 'DOCKER',
        mode: 'ONE_OFF',
        runtimeImage: 'alpine:3.21',
      },
    });

    await expect(
      broker.createGrant('exec-bad-2', alice, wrongHostCfg, {
        computeProviderId: 'cp-1',
        ownerType: 'user',
        ownerId: 'alice',
        credentialMetadataId: null,
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('propagates SecretStoreUnavailableError (NF17) and maps missing/revoked grants to CredentialUnavailableError', async () => {
    const cfg = interpreter.interpret({
      schemaVersion: '0.1-alpha',
      metadata: { dtId: 'dt-ok' },
      assets: { lifecycle: { execute: ['echo', 'ok'] } },
      infrastructure: {
        platform: 'DOCKER',
        mode: 'ONE_OFF',
        runtimeImage: 'alpine:3.21',
      },
    });

    await broker.createGrant('exec-err', alice, cfg, {
      computeProviderId: 'cp-1',
      ownerType: 'user',
      ownerId: 'alice',
      credentialMetadataId: '0194b8c2-0000-7000-8000-000000000001',
    });

    store.setUnavailable(true);
    await expect(
      broker.resolveForExecution('exec-err', ['compute_provider']),
    ).rejects.toBeInstanceOf(SecretStoreUnavailableError);

    store.setUnavailable(false);
    await broker.revokeGrant('exec-err');
    await expect(
      broker.resolveForExecution('exec-err', ['compute_provider']),
    ).rejects.toMatchObject({
      name: 'CredentialUnavailableError',
      code: 'compute_provider_credential_unavailable',
    });

    await expect(
      broker.resolveForExecution('exec-missing', ['external_service:db']),
    ).rejects.toBeInstanceOf(CredentialUnavailableError);
  });

  it('reaps aged orphaned grants without corresponding execution rows', async () => {
    const cfg = interpreter.interpret({
      schemaVersion: '0.1-alpha',
      metadata: { dtId: 'dt-orphan' },
      assets: { lifecycle: { execute: ['echo'] } },
      infrastructure: {
        platform: 'DOCKER',
        mode: 'ONE_OFF',
        runtimeImage: 'alpine:3.21',
      },
    });

    await broker.createGrant('exec-orphan', alice, cfg, {
      computeProviderId: 'cp-1',
      ownerType: 'user',
      ownerId: 'alice',
      credentialMetadataId: null,
    });
    await broker.createGrant('exec-live', alice, cfg, {
      computeProviderId: 'cp-1',
      ownerType: 'user',
      ownerId: 'alice',
      credentialMetadataId: null,
    });

    nowMs += 301_000;
    const existCheck: IExecutionExistenceCheck = {
      exists: async (id) => id === 'exec-live',
    };
    const reaper = new OrphanGrantReaper(
      repo,
      broker,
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

    await expect(reaper.reapOrphanedGrants()).resolves.toBe(1);
    expect(
      (await repo.findGrant(null, 'exec-orphan'))?.revokedAt,
    ).not.toBeNull();
    expect((await repo.findGrant(null, 'exec-live'))?.revokedAt).toBeNull();
  });
});

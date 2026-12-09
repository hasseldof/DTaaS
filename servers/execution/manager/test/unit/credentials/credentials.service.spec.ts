import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from '@jest/globals';
import type { Provider } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  AccessPolicy,
  AUTHORIZATION_POLICY,
  HttpAuthzMapper,
} from '../../../src/auth/index.js';
import { AppError } from '../../../src/common/errors/app.error.js';
import { CLOCK_TOKEN } from '../../../src/common/utils/clock.js';
import {
  CONFIG_SERVICE,
  type IConfig,
} from '../../../src/config/config.interface.js';
import CredentialsService from '../../../src/credentials/credentials.service.js';
import {
  COMPUTE_PROVIDER_CREDENTIAL_CHECK,
  CREDENTIAL_READ_REPOSITORY,
  CREDENTIAL_UNIT_OF_WORK,
  type IComputeProviderCredentialCheck,
  InMemorySecretStore,
  SECRET_STORE,
  SecretWriteConflictError,
} from '../../../src/credentials/index.js';
import InMemoryCredentialRepository, {
  InMemoryCredentialUnitOfWork,
  InMemoryExecutionGrantRepository,
} from '../../support/in-memory-credential.repository.js';
import InMemoryCredentialPurgeQueue from '../../support/in-memory-credential-purge.queue.js';

describe('CredentialsService', () => {
  const alice = { sub: 'alice' };
  const bob = { sub: 'bob' };

  let repo: InMemoryCredentialRepository;
  let grantsRepo: InMemoryExecutionGrantRepository;
  let uow: InMemoryCredentialUnitOfWork;
  let store: InMemorySecretStore;
  let purgeQueue: InMemoryCredentialPurgeQueue;
  let providerReferencedIds: Set<string>;
  let nowMs: number;
  let credentialsFile: string | undefined;

  function makeService(
    customStore?: InMemorySecretStore,
    customProviderCheck?: IComputeProviderCredentialCheck,
  ): CredentialsService {
    const config = {
      getCredentials: () => ({
        storeKind: 'memory',
        file: credentialsFile,
        openbao: { mountPath: 'secret', timeoutMs: 5000 },
        orphanGrantGraceSec: 300,
        orphanGrantPollSec: 60,
        deleteMarkerTtlSec: 30,
      }),
      getProviderRegistry: () => ({
        file: undefined,
        deleteMarkerTtlSec: 30,
      }),
    } as unknown as IConfig;

    const providerCheck: IComputeProviderCredentialCheck = {
      isCredentialReferenced: async (id) => providerReferencedIds.has(id),
    };

    return new CredentialsService(
      repo,
      uow,
      customStore ?? store,
      new AccessPolicy(),
      new HttpAuthzMapper(),
      config,
      { now: () => new Date(nowMs) },
      customProviderCheck ?? providerCheck,
    );
  }

  beforeEach(() => {
    repo = new InMemoryCredentialRepository();
    grantsRepo = new InMemoryExecutionGrantRepository();
    store = new InMemorySecretStore();
    purgeQueue = new InMemoryCredentialPurgeQueue();
    uow = new InMemoryCredentialUnitOfWork(repo, grantsRepo, purgeQueue);
    providerReferencedIds = new Set();
    nowMs = Date.parse('2026-12-01T10:00:00.000Z');
    repo.setNowProvider(() => nowMs);
    credentialsFile = undefined;
  });

  it('enrols, lists without secretRef, rotates, and rejects kind mismatch (422) and read-only store (501)', async () => {
    const service = makeService();
    const created = await service.enroll(alice, {
      name: 'alice-reg',
      domain: 'container_registry',
      host: 'Registry.Example.ORG.:443',
      payload: {
        kind: 'basic',
        username: 'alice',
        password: 'SECRET-PASSWORD-1',
      },
    });

    expect(created.host).toBe('registry.example.org');
    expect('secretRef' in created).toBe(false);
    expect(await service.list(bob, 'me')).toEqual([]);

    await expect(
      service.rotate(alice, created.id, {
        kind: 'token',
        token: 'NEW-SECRET-TOKEN',
      }),
    ).rejects.toMatchObject({ status: 422 });

    const rotated = await service.rotate(alice, created.id, {
      kind: 'basic',
      username: 'alice',
      password: 'SECRET-PASSWORD-2',
    });
    expect(rotated.secretVersion).toBe(2);

    const readOnlyService = makeService(
      new InMemorySecretStore({ readOnly: true }),
    );
    await expect(
      readOnlyService.enroll(alice, {
        name: 'ro',
        domain: 'external_service',
        payload: { kind: 'token', token: 'SECRET-TOKEN-1' },
      }),
    ).rejects.toMatchObject({ status: 501 });
  });

  it('enforces FR29 delete guards (active grant, compute provider ref, expired marker takeover) and purges via worker', async () => {
    const service = makeService();
    const cred = await service.enroll(alice, {
      name: 'alice-cred',
      domain: 'compute_provider',
      payload: { kind: 'token', token: 'SECRET-DOCKER-CERT' },
    });

    // 1. Referenced by active execution grant -> 409 and deletion reservation rolled back
    await grantsRepo.create('exec-1', new Date(nowMs), [
      {
        executionId: 'exec-1',
        bindingKey: 'compute_provider',
        credentialMetadataId: cred.id,
        domain: 'compute_provider',
      },
    ]);
    await expect(service.delete(alice, cred.id)).rejects.toMatchObject({
      status: 409,
    });
    expect((await repo.findById(cred.id))?.deletingAt).toBeNull();

    // Revoke grant, now referenced by compute provider -> 409 & marker cleared outside rolling-back TX
    await grantsRepo.revoke('exec-1', new Date(nowMs + 1000));
    providerReferencedIds.add(cred.id);
    await expect(service.delete(alice, cred.id)).rejects.toMatchObject({
      status: 409,
    });
    expect((await repo.findById(cred.id))?.deletingAt).toBeNull();

    // 2. Expired marker takeover during external provider check -> TX 2 loses fence -> 409
    providerReferencedIds.delete(cred.id);
    const racingService = new CredentialsService(
      repo,
      uow,
      store,
      new AccessPolicy(),
      new HttpAuthzMapper(),
      {
        getCredentials: () => ({
          storeKind: 'memory',
          openbao: { mountPath: 'secret', timeoutMs: 5000 },
          orphanGrantGraceSec: 300,
          orphanGrantPollSec: 60,
          deleteMarkerTtlSec: 30,
        }),
        getProviderRegistry: () => ({
          file: undefined,
          deleteMarkerTtlSec: 30,
        }),
      } as unknown as IConfig,
      { now: () => new Date(nowMs) },
      {
        isCredentialReferenced: async (id) => {
          nowMs += 31_000; // marker expires while slow external check runs
          await uow.run(({ credentials }) =>
            credentials.acquireDeletionReservation(id, 30),
          );
          return false;
        },
      },
    );
    await expect(racingService.delete(alice, cred.id)).rejects.toBeInstanceOf(
      AppError,
    );
    expect(purgeQueue.enqueued).toEqual([]);

    // Clear stale marker after TTL and perform clean delete + purge
    nowMs += 31_000;
    const deleted = await service.delete(alice, cred.id);
    expect(deleted.purgeState).toBe('queued');
    expect(purgeQueue.enqueued).toEqual([cred.id]);

    const secretRef = repo.getRawStored(cred.id)!.secretRef;
    expect(store.has(secretRef)).toBe(true);
    await service.purgeDeletedSecret(cred.id);
    expect(store.has(secretRef)).toBe(false);
    expect(repo.getRawStored(cred.id)?.purgedAt).not.toBeNull();
  });

  it('clears the deletion reservation when the provider reference check throws', async () => {
    const failure = new Error('providers database unavailable');
    const service = makeService(undefined, {
      isCredentialReferenced: async () => {
        throw failure;
      },
    });
    const cred = await service.enroll(alice, {
      name: 'alice-cred',
      domain: 'compute_provider',
      payload: { kind: 'token', token: 'SECRET-DOCKER-CERT' },
    });

    await expect(service.delete(alice, cred.id)).rejects.toBe(failure);
    expect((await repo.findById(cred.id))?.deletingAt).toBeNull();
  });

  it('rejects rotation (409) without touching the secret store while deletion is in progress', async () => {
    const service = makeService();
    const cred = await service.enroll(alice, {
      name: 'alice-token',
      domain: 'external_service',
      payload: { kind: 'token', token: 'SECRET-TOKEN-1' },
    });
    await uow.run(({ credentials }) =>
      credentials.acquireDeletionReservation(cred.id, 30),
    );

    await expect(
      service.rotate(alice, cred.id, {
        kind: 'token',
        token: 'SECRET-TOKEN-2',
      }),
    ).rejects.toMatchObject({ status: 409 });
    const secretRef = repo.getRawStored(cred.id)!.secretRef;
    expect((await store.read(secretRef, 'token')).version).toBe(1);
  });

  it('cannot be wired without the compute-provider reference check, so the delete guard is never skipped', async () => {
    const providers: Provider[] = [
      CredentialsService,
      HttpAuthzMapper,
      { provide: CREDENTIAL_READ_REPOSITORY, useValue: repo },
      { provide: CREDENTIAL_UNIT_OF_WORK, useValue: uow },
      { provide: SECRET_STORE, useValue: store },
      { provide: AUTHORIZATION_POLICY, useValue: new AccessPolicy() },
      { provide: CONFIG_SERVICE, useValue: {} },
      { provide: CLOCK_TOKEN, useValue: { now: () => new Date(nowMs) } },
    ];

    await expect(
      Test.createTestingModule({ providers }).compile(),
    ).rejects.toThrow(/COMPUTE_PROVIDER_CREDENTIAL_CHECK/);
    const wired = await Test.createTestingModule({
      providers: [
        ...providers,
        {
          provide: COMPUTE_PROVIDER_CREDENTIAL_CHECK,
          useValue: { isCredentialReferenced: async () => false },
        },
      ],
    }).compile();
    expect(wired.get(CredentialsService)).toBeInstanceOf(CredentialsService);
  });

  it('rejects rotation as a conflict without recreating a secret the purge already removed', async () => {
    const service = makeService();
    const cred = await service.enroll(alice, {
      name: 'alice-token',
      domain: 'external_service',
      payload: { kind: 'token', token: 'SECRET-TOKEN-1' },
    });
    const secretRef = repo.getRawStored(cred.id)!.secretRef;
    await store.deleteManaged!(secretRef);

    await expect(
      service.rotate(alice, cred.id, {
        kind: 'token',
        token: 'SECRET-TOKEN-2',
      }),
    ).rejects.toBeInstanceOf(SecretWriteConflictError);
    expect(store.has(secretRef)).toBe(false);
    expect((await repo.findById(cred.id))?.secretVersion).toBe(1);
  });

  it('syncs platform-credentials.yaml and protects config credentials from REST mutation (403)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'execms-creds-yaml-'));
    try {
      credentialsFile = path.join(dir, 'platform-credentials.yaml');
      writeFileSync(
        credentialsFile,
        [
          'credentials:',
          '  - name: shared-gitlab',
          '    ownerType: platform',
          '    domain: compute_provider',
          '    payloadKind: token',
          '    host: gitlab.example.org',
          '    secretRef: compute-providers/shared-gitlab',
          '  - name: shared-assets',
          '    ownerType: platform',
          '    domain: asset_store',
          '    payloadKind: token',
          '    host: gitlab.example.org',
          '    secretRef: asset-stores/shared-assets',
        ].join('\n'),
        'utf8',
      );

      const service = makeService();
      await expect(service.syncConfiguredCredentials()).resolves.toEqual([]);

      // Platform compute_provider credential is hidden from REST list/get/mutate (NF5 -> 404)
      const visible = await service.list(alice, 'all');
      expect(visible.map((c) => c.name)).toEqual(['shared-assets']);
      const hiddenProviderCred = await repo.findActiveByName(
        'platform',
        null,
        'shared-gitlab',
      );
      expect(hiddenProviderCred).toBeDefined();
      await expect(
        service.rotate(alice, hiddenProviderCred!.id, {
          kind: 'token',
          token: 'NEW-TOKEN-1234',
        }),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        service.delete(alice, hiddenProviderCred!.id),
      ).rejects.toMatchObject({ status: 404 });

      // Attempting to rotate/delete platform asset_store config credential returns 403
      await expect(
        service.rotate(alice, visible[0].id, {
          kind: 'token',
          token: 'NEW-TOKEN-1234',
        }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(service.delete(alice, visible[0].id)).rejects.toMatchObject({
        status: 403,
      });

      // Removing compute_provider credential from YAML returns its ID for Step 2 auto-disable
      writeFileSync(
        credentialsFile,
        [
          'credentials:',
          '  - name: shared-assets',
          '    ownerType: platform',
          '    domain: asset_store',
          '    payloadKind: token',
          '    host: gitlab.example.org',
          '    secretRef: asset-stores/shared-assets',
        ].join('\n'),
        'utf8',
      );
      const removedIds = await service.syncConfiguredCredentials();
      expect(removedIds).toHaveLength(1);

      // Missing mandatory host on container_registry/asset_store fails boot validation
      writeFileSync(
        credentialsFile,
        [
          'credentials:',
          '  - name: bad-assets',
          '    ownerType: platform',
          '    domain: asset_store',
          '    payloadKind: token',
          '    secretRef: asset-stores/bad',
        ].join('\n'),
        'utf8',
      );
      await expect(service.syncConfiguredCredentials()).rejects.toThrow(
        /requires a host/i,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

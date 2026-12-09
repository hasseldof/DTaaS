import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import type { Pool } from 'pg';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import { OpenBaoSecretStore } from '../../src/credentials/index.js';
import PgBossCredentialPurgeQueue from '../../src/credentials/queue/pg-boss-credential-purge.queue.js';
import PgCredentialReadRepository from '../../src/credentials/repositories/pg-credential-read.repository.js';
import PgCredentialUnitOfWork from '../../src/credentials/repositories/pg-credential.uow.js';
import PgExecutionGrantReadRepository from '../../src/credentials/repositories/pg-execution-grant-read.repository.js';
import PgComputeProviderRepository from '../../src/provider-registry/repositories/pg-compute-provider.repository.js';
import { defineComputeProviderRepositoryContract } from '../contracts/compute-provider-repository.contract.js';
import { defineCredentialRepositoryContract } from '../contracts/credential-repository.contract.js';
import { defineSecretStoreContract } from '../contracts/secret-store.contract.js';
import {
  createIntegrationConfig,
  createIsolatedTestDatabase,
  dropTestDatabase,
  getLiveOpenBaoAuth,
  LIVE_OPENBAO_URL,
  LIVE_PG_BASE_URL,
  RUN_LIVE,
} from './support/live-env.js';

const describeLive = RUN_LIVE ? describe : describe.skip;

jest.setTimeout(30_000);

describeLive('PostgreSQL & OpenBao live integration', () => {
  const credDb = 'int_execms_credentials';
  const provDb = 'int_execms_providers';
  let credPool: Pool;
  let provPool: Pool;
  let activeQueue: PgBossCredentialPurgeQueue | undefined;

  beforeAll(async () => {
    credPool = await createIsolatedTestDatabase(credDb, 'credentials');
    provPool = await createIsolatedTestDatabase(provDb, 'providers');
  });

  afterAll(async () => {
    await activeQueue?.stop().catch(() => {});
    activeQueue = undefined;
    await dropTestDatabase(credDb, credPool);
    await dropTestDatabase(provDb, provPool);
  });

  defineCredentialRepositoryContract('PgCredentialReadRepository', async () => {
    await credPool.query(
      'TRUNCATE TABLE execution_grant_binding, execution_grant, credential_metadata RESTART IDENTITY CASCADE',
    );
    const noopOutboxFactory = {
      createScopedOutbox: () => ({ schedulePurge: async () => undefined }),
    };
    return {
      repo: new PgCredentialReadRepository(credPool),
      grants: new PgExecutionGrantReadRepository(credPool),
      uow: new PgCredentialUnitOfWork(noopOutboxFactory, credPool),
    };
  });

  defineComputeProviderRepositoryContract(
    'PgComputeProviderRepository',
    async () => {
      await provPool.query('TRUNCATE TABLE compute_provider RESTART IDENTITY');
      return { repo: new PgComputeProviderRepository(provPool) };
    },
  );

  defineSecretStoreContract('OpenBaoSecretStore (AppRole + Raft)', async () => {
    const auth = getLiveOpenBaoAuth();
    const store = new OpenBaoSecretStore({
      url: LIVE_OPENBAO_URL,
      mountPath: 'secret',
      roleId: auth.roleId,
      secretId: auth.secretId,
      timeoutMs: 5000,
    });
    return {
      store,
      cleanup: async () => {
        await store.deleteManaged('em/managed/cred-contract-1');
      },
    };
  });

  it('enqueues pg-boss credential-purge atomically via UoW on softDelete, purges OpenBao secret, and marks purgedAt', async () => {
    await credPool.query(
      'TRUNCATE TABLE execution_grant_binding, execution_grant, credential_metadata RESTART IDENTITY CASCADE',
    );
    const repo = new PgCredentialReadRepository(credPool);
    const auth = getLiveOpenBaoAuth();
    const store = new OpenBaoSecretStore({
      url: LIVE_OPENBAO_URL,
      mountPath: 'secret',
      roleId: auth.roleId,
      secretId: auth.secretId,
      timeoutMs: 5000,
    });
    const config = createIntegrationConfig({
      credentialsUrl: `${LIVE_PG_BASE_URL}/${credDb}`,
    });
    const queue = new PgBossCredentialPurgeQueue(config);
    activeQueue = queue;
    const uow = new PgCredentialUnitOfWork(queue, credPool);

    try {
      const id = generateUuidV7();
      const created = await store.createManaged(id, {
        kind: 'token',
        token: 'purge-me-secret-123',
      });
      await uow.run(({ credentials }) =>
        credentials.create({
          id,
          name: 'purge-test',
          ownerType: 'user',
          ownerId: 'alice',
          domain: 'asset_store',
          payloadKind: 'token',
          host: 'git.example.org',
          secretRef: created.secretRef,
          secretVersion: created.version ?? 1,
          managedBy: 'api',
          createdAt: new Date(),
        }),
      );

      let purgedResolve!: () => void;
      const purgedDone = new Promise<void>((resolve) => {
        purgedResolve = resolve;
      });

      await queue.startWorker(async (credentialId) => {
        const res = await credPool.query<{
          secret_ref: string;
          deleted_at: Date | null;
          purged_at: Date | null;
        }>(
          'SELECT secret_ref, deleted_at, purged_at FROM credential_metadata WHERE credential_metadata_id = $1',
          [credentialId],
        );
        const row = res.rows[0];
        if (row && row.purged_at === null) {
          await store.deleteManaged(row.secret_ref);
          await uow.run(({ credentials }) =>
            credentials.markPurged(credentialId, new Date()),
          );
          purgedResolve();
        }
      });

      const reservation = await uow.run(({ credentials }) =>
        credentials.acquireDeletionReservation(id, 30),
      );
      expect(reservation.status).toBe('reserved');
      if (reservation.status !== 'reserved') return;

      await uow.run(async ({ credentials, purgeOutbox }) => {
        const deleted = await credentials.softDelete(
          id,
          reservation.marker,
          new Date(),
        );
        expect(deleted).toBe(true);
        await purgeOutbox.schedulePurge(id);
      });

      await purgedDone;
      expect(await repo.findById(id)).toBeUndefined();
      const finalRes = await credPool.query<{
        deleted_at: Date | null;
        purged_at: Date | null;
      }>(
        'SELECT deleted_at, purged_at FROM credential_metadata WHERE credential_metadata_id = $1',
        [id],
      );
      expect(finalRes.rows[0]?.deleted_at).toBeTruthy();
      expect(finalRes.rows[0]?.purged_at).toBeTruthy();
      await expect(
        store.read(created.secretRef, 'token'),
      ).rejects.toBeDefined();
    } finally {
      await queue.stop();
      if (activeQueue === queue) {
        activeQueue = undefined;
      }
    }
  });
});

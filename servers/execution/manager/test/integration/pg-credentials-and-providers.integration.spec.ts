import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import type { Pool } from 'pg';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import { OpenBaoSecretStore } from '../../src/credentials/index.js';
import PgBossCredentialPurgeQueue from '../../src/credentials/queue/pg-boss-credential-purge.queue.js';
import PgCredentialRepository from '../../src/credentials/repositories/pg-credential.repository.js';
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

  defineCredentialRepositoryContract('PgCredentialRepository', async () => {
    await credPool.query(
      'TRUNCATE TABLE execution_grant_binding, execution_grant, credential_metadata RESTART IDENTITY CASCADE',
    );
    return { repo: new PgCredentialRepository(credPool) };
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

  it('enqueues pg-boss credential-purge atomically on softDelete, purges OpenBao secret, and marks purgedAt', async () => {
    await credPool.query(
      'TRUNCATE TABLE execution_grant_binding, execution_grant, credential_metadata RESTART IDENTITY CASCADE',
    );
    const repo = new PgCredentialRepository(credPool);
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

    try {
      const id = generateUuidV7();
      const created = await store.createManaged(id, {
        kind: 'token',
        token: 'purge-me-secret-123',
      });
      await repo.withTransaction((tx) =>
        repo.insertMetadata(tx, {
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
          await repo.markPurged(credentialId, new Date());
          purgedResolve();
        }
      });

      const marker = await repo.withTransaction((tx) =>
        repo.markDeleting(tx, id, 30),
      );
      expect(marker).toBeInstanceOf(Date);

      await repo.withTransaction(async (tx) => {
        const deleted = await repo.softDelete(tx, id, marker!, new Date());
        expect(deleted).toBe(true);
        await queue.enqueueCredentialPurge(tx, id);
      });

      await purgedDone;
      expect(await repo.findMetadataById(null, id)).toBeUndefined();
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

import { describe, expect, it } from '@jest/globals';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import type { ICredentialRepository } from '../../src/credentials/index.js';

export function defineCredentialRepositoryContract(
  name: string,
  createRepo: () => Promise<{
    repo: ICredentialRepository;
    cleanup?: () => Promise<void>;
  }>,
): void {
  describe(`ICredentialRepository contract (${name})`, () => {
    it('enforces active-name uniqueness and allows re-enrolment after soft delete', async () => {
      const { repo, cleanup } = await createRepo();
      try {
        const id1 = generateUuidV7(1_700_000_000_000);
        const now = new Date('2026-12-01T10:00:00.000Z');
        await repo.withTransaction((tx) =>
          repo.insertMetadata(tx, {
            id: id1,
            name: 'alice-git',
            ownerType: 'user',
            ownerId: 'alice',
            domain: 'asset_store',
            payloadKind: 'token',
            host: 'gitlab.example.org',
            secretRef: `em/managed/${id1}`,
            secretVersion: 1,
            managedBy: 'api',
            createdAt: now,
          }),
        );

        await expect(
          repo.withTransaction((tx) =>
            repo.insertMetadata(tx, {
              id: generateUuidV7(1_700_000_001_000),
              name: 'alice-git',
              ownerType: 'user',
              ownerId: 'alice',
              domain: 'asset_store',
              payloadKind: 'token',
              host: 'gitlab.example.org',
              secretRef: 'em/managed/dup',
              secretVersion: 1,
              managedBy: 'api',
              createdAt: now,
            }),
          ),
        ).rejects.toThrow(/already exists/i);

        const marker = await repo.withTransaction((tx) =>
          repo.markDeleting(tx, id1, 30),
        );
        expect(marker).toBeInstanceOf(Date);

        const deleted = await repo.withTransaction((tx) =>
          repo.softDelete(
            tx,
            id1,
            marker!,
            new Date('2026-12-01T10:01:00.000Z'),
          ),
        );
        expect(deleted).toBe(true);

        const id2 = generateUuidV7(1_700_000_002_000);
        const reenrolled = await repo.withTransaction((tx) =>
          repo.insertMetadata(tx, {
            id: id2,
            name: 'alice-git',
            ownerType: 'user',
            ownerId: 'alice',
            domain: 'asset_store',
            payloadKind: 'token',
            host: 'gitlab.example.org',
            secretRef: `em/managed/${id2}`,
            secretVersion: 1,
            managedBy: 'api',
            createdAt: new Date('2026-12-01T10:02:00.000Z'),
          }),
        );
        expect(reenrolled.id).toBe(id2);
      } finally {
        if (cleanup) await cleanup();
      }
    });

    it('fences clearDeleting and softDelete on expectedDeletingAt', async () => {
      const { repo, cleanup } = await createRepo();
      try {
        const id = generateUuidV7(1_700_000_000_000);
        await repo.withTransaction((tx) =>
          repo.insertMetadata(tx, {
            id,
            name: 'cred-1',
            ownerType: 'user',
            ownerId: 'alice',
            domain: 'external_service',
            payloadKind: 'token',
            host: null,
            secretRef: `em/managed/${id}`,
            secretVersion: 1,
            managedBy: 'api',
            createdAt: new Date('2026-12-01T10:00:00.000Z'),
          }),
        );

        const marker = await repo.withTransaction((tx) =>
          repo.markDeleting(tx, id, 30),
        );
        expect(marker).not.toBeNull();

        const staleDate = new Date(marker!.getTime() - 10_000);
        await expect(
          repo.withTransaction((tx) => repo.clearDeleting(tx, id, staleDate)),
        ).resolves.toBe(false);
        await expect(
          repo.withTransaction((tx) =>
            repo.softDelete(tx, id, staleDate, new Date()),
          ),
        ).resolves.toBe(false);

        await expect(
          repo.withTransaction((tx) => repo.clearDeleting(tx, id, marker!)),
        ).resolves.toBe(true);
      } finally {
        if (cleanup) await cleanup();
      }
    });

    it('hides platform compute_provider credentials in listActive and tracks active grants', async () => {
      const { repo, cleanup } = await createRepo();
      try {
        const pProvId = generateUuidV7(1_700_000_000_000);
        const pAssetId = generateUuidV7(1_700_000_001_000);
        const userCredId = generateUuidV7(1_700_000_002_000);
        const now = new Date('2026-12-01T10:00:00.000Z');

        await repo.withTransaction(async (tx) => {
          await repo.syncConfigured(
            tx,
            [
              {
                name: 'plat-gitlab',
                ownerType: 'platform',
                domain: 'compute_provider',
                payloadKind: 'token',
                host: 'gitlab.example.org',
                secretRef: 'cp/gitlab',
              },
              {
                name: 'plat-assets',
                ownerType: 'platform',
                domain: 'asset_store',
                payloadKind: 'token',
                host: 'gitlab.example.org',
                secretRef: 'assets/ro',
              },
            ],
            now,
          );
          await repo.insertMetadata(tx, {
            id: userCredId,
            name: 'alice-influx',
            ownerType: 'user',
            ownerId: 'alice',
            domain: 'external_service',
            payloadKind: 'token',
            host: null,
            secretRef: `em/managed/${userCredId}`,
            secretVersion: 1,
            managedBy: 'api',
            createdAt: now,
          });
        });

        const visibleToAlice = await repo.listActive(
          { userId: 'alice', includePlatform: true },
          'all',
        );
        expect(visibleToAlice.map((c) => c.name).sort()).toEqual([
          'alice-influx',
          'plat-assets',
        ]);
        const userOnlyAlice = await repo.listActive(
          { userId: 'alice', includePlatform: false },
          'all',
        );
        expect(userOnlyAlice.map((c) => c.name)).toEqual(['alice-influx']);
        expect(pProvId).not.toBe(pAssetId);

        const execId = generateUuidV7(1_700_000_003_000);
        await repo.withTransaction((tx) =>
          repo.insertGrant(tx, execId, now, [
            {
              executionId: execId,
              bindingKey: 'external_service:tsdb',
              credentialMetadataId: userCredId,
              domain: 'external_service',
            },
          ]),
        );

        const activeCount = await repo.withTransaction((tx) =>
          repo.countActiveBindings(tx, userCredId),
        );
        expect(activeCount).toBe(1);

        await repo.revokeGrant(
          null,
          execId,
          new Date('2026-12-01T10:05:00.000Z'),
        );
        const afterRevoke = await repo.withTransaction((tx) =>
          repo.countActiveBindings(tx, userCredId),
        );
        expect(afterRevoke).toBe(0);
      } finally {
        if (cleanup) await cleanup();
      }
    });
  });
}

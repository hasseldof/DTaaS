import { describe, expect, it } from '@jest/globals';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import type {
  ICredentialReadRepository,
  ICredentialUnitOfWork,
  IExecutionGrantReadRepository,
} from '../../src/credentials/index.js';

export function defineCredentialRepositoryContract(
  name: string,
  createContext: () => Promise<{
    repo: ICredentialReadRepository;
    grants: IExecutionGrantReadRepository;
    uow: ICredentialUnitOfWork;
    cleanup?: () => Promise<void>;
  }>,
): void {
  describe(`ICredentialReadRepository & ICredentialUnitOfWork contract (${name})`, () => {
    it('enforces active-name uniqueness and allows re-enrolment after soft delete', async () => {
      const { uow, cleanup } = await createContext();
      try {
        const id1 = generateUuidV7(1_700_000_000_000);
        const now = new Date('2026-12-01T10:00:00.000Z');
        await uow.run(({ credentials }) =>
          credentials.create({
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
          uow.run(({ credentials }) =>
            credentials.create({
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

        const reservation = await uow.run(({ credentials }) =>
          credentials.acquireDeletionReservation(id1, 30),
        );
        expect(reservation.status).toBe('reserved');
        if (reservation.status !== 'reserved') return;

        const deleted = await uow.run(({ credentials }) =>
          credentials.softDelete(
            id1,
            reservation.marker,
            new Date('2026-12-01T10:01:00.000Z'),
          ),
        );
        expect(deleted).toBe(true);

        const id2 = generateUuidV7(1_700_000_002_000);
        const reenrolled = await uow.run(({ credentials }) =>
          credentials.create({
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

    it('fences clearDeletionReservation, softDelete, and ensureActiveForBinding on reservation marker', async () => {
      const { uow, cleanup } = await createContext();
      try {
        const id = generateUuidV7(1_700_000_000_000);
        await uow.run(({ credentials }) =>
          credentials.create({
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

        await expect(
          uow.run(({ credentials }) =>
            credentials.ensureActiveForBinding([id]),
          ),
        ).resolves.toBe(true);

        const reservation = await uow.run(({ credentials }) =>
          credentials.acquireDeletionReservation(id, 30),
        );
        expect(reservation.status).toBe('reserved');
        if (reservation.status !== 'reserved') return;

        // While reserved for deletion, ensureActiveForBinding rejects binding and a second reserve reports already_deleting
        await expect(
          uow.run(({ credentials }) =>
            credentials.ensureActiveForBinding([id]),
          ),
        ).resolves.toBe(false);
        await expect(
          uow.run(({ credentials }) =>
            credentials.acquireDeletionReservation(id, 30),
          ),
        ).resolves.toEqual({ status: 'already_deleting' });

        const staleDate = new Date(reservation.marker.getTime() - 10_000);
        await expect(
          uow.run(({ credentials }) =>
            credentials.clearDeletionReservation(id, staleDate),
          ),
        ).resolves.toBe(false);
        await expect(
          uow.run(({ credentials }) =>
            credentials.softDelete(id, staleDate, new Date()),
          ),
        ).resolves.toBe(false);

        await expect(
          uow.run(({ credentials }) =>
            credentials.clearDeletionReservation(id, reservation.marker),
          ),
        ).resolves.toBe(true);
      } finally {
        if (cleanup) await cleanup();
      }
    });

    it('hides platform compute_provider credentials in listActive and tracks active grants', async () => {
      const { repo, grants, uow, cleanup } = await createContext();
      try {
        const pProvId = generateUuidV7(1_700_000_000_000);
        const pAssetId = generateUuidV7(1_700_000_001_000);
        const userCredId = generateUuidV7(1_700_000_002_000);
        const now = new Date('2026-12-01T10:00:00.000Z');

        await uow.run(async ({ credentials }) => {
          await credentials.syncConfigured(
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
          await credentials.create({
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
        await uow.run(({ grants: txGrants }) =>
          txGrants.create(execId, now, [
            {
              executionId: execId,
              bindingKey: 'external_service:tsdb',
              credentialMetadataId: userCredId,
              domain: 'external_service',
            },
          ]),
        );

        expect(await grants.countActiveBindings(userCredId)).toBe(1);

        await uow.run(({ grants: txGrants }) =>
          txGrants.revoke(execId, new Date('2026-12-01T10:05:00.000Z')),
        );
        expect(await grants.countActiveBindings(userCredId)).toBe(0);
      } finally {
        if (cleanup) await cleanup();
      }
    });
  });
}

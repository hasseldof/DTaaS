import { describe, expect, it } from '@jest/globals';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import type { IComputeProviderRepository } from '../../src/provider-registry/index.js';

export function defineComputeProviderRepositoryContract(
  name: string,
  createRepo: () => Promise<{
    repo: IComputeProviderRepository;
    cleanup?: () => Promise<void>;
  }>,
): void {
  describe(`IComputeProviderRepository contract (${name})`, () => {
    it('enforces scope-unique names, credential reference lookup, and fenced delete markers', async () => {
      const { repo, cleanup } = await createRepo();
      try {
        const now = new Date('2026-12-02T10:00:00.000Z');
        const id1 = generateUuidV7(1_700_000_000_000);
        const credId = generateUuidV7(1_700_000_000_001);

        await repo.insert({
          id: id1,
          name: 'alice-docker',
          displayName: 'Alice Docker',
          ownerType: 'user',
          ownerId: 'alice',
          providerKind: 'docker',
          os: 'linux',
          arch: 'amd64',
          isContinuousSupported: true,
          maxJobDurationSec: 0,
          priority: 0,
          capabilities: { gpuCount: 0 },
          config: { url: 'http://docker:2375', defaultUser: '1000:1000' },
          credentialMetadataId: credId,
          managedBy: 'api',
          status: 'ready',
          createdAt: now,
          updatedAt: now,
        });

        await expect(
          repo.insert({
            id: generateUuidV7(1_700_000_000_002),
            name: 'alice-docker',
            displayName: 'Duplicate',
            ownerType: 'user',
            ownerId: 'alice',
            providerKind: 'docker',
            os: 'linux',
            arch: 'amd64',
            isContinuousSupported: true,
            maxJobDurationSec: 0,
            priority: 0,
            capabilities: {},
            config: { url: 'http://docker:2375', defaultUser: '1000:1000' },
            credentialMetadataId: null,
            managedBy: 'api',
            status: 'ready',
            createdAt: now,
            updatedAt: now,
          }),
        ).rejects.toThrow(/already exists/i);

        expect(await repo.existsByCredentialId(credId)).toBe(true);

        // includePlatform: false hides platform providers while includePlatform: true returns them
        await repo.insert({
          id: generateUuidV7(1_700_000_000_009),
          name: 'platform-docker',
          displayName: 'Platform Docker',
          ownerType: 'platform',
          ownerId: null,
          providerKind: 'docker',
          os: 'linux',
          arch: 'amd64',
          isContinuousSupported: true,
          maxJobDurationSec: 0,
          priority: 0,
          capabilities: {},
          config: { url: 'http://docker:2375', defaultUser: '1000:1000' },
          credentialMetadataId: null,
          managedBy: 'config',
          status: 'ready',
          createdAt: now,
          updatedAt: now,
        });
        const withPlatform = await repo.list(
          { userId: 'alice', includePlatform: true },
          'all',
        );
        expect(withPlatform.map((p) => p.name).sort()).toEqual([
          'alice-docker',
          'platform-docker',
        ]);
        const withoutPlatform = await repo.list(
          { userId: 'alice', includePlatform: false },
          'all',
        );
        expect(withoutPlatform.map((p) => p.name)).toEqual(['alice-docker']);

        const marker = await repo.markDeleting(id1, 30);
        expect(marker).toBeInstanceOf(Date);

        const stale = new Date(marker!.getTime() - 5000);
        expect(await repo.clearDeleting(id1, stale)).toBe(false);
        expect(await repo.deleteById(id1, stale)).toBe(false);
        expect(await repo.deleteById(id1, marker!)).toBe(true);
        expect(await repo.existsByCredentialId(credId)).toBe(false);
      } finally {
        if (cleanup) await cleanup();
      }
    });
  });
}

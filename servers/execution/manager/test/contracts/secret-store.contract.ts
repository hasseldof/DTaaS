import { describe, expect, it } from '@jest/globals';
import {
  type ISecretStore,
  SecretPayloadInvalidError,
} from '../../src/credentials/index.js';

export function defineSecretStoreContract(
  name: string,
  createStore: () => Promise<{
    store: ISecretStore;
    cleanup?: () => Promise<void>;
  }>,
): void {
  describe(`ISecretStore contract (${name})`, () => {
    it('writes, reads, rotates, and idempotently deletes managed secrets', async () => {
      const { store, cleanup } = await createStore();
      try {
        expect(await store.healthCheck()).toBe(true);
        const created = await store.createManaged!('cred-contract-1', {
          kind: 'token',
          token: 'SECRET-TOKEN-VALUE-1',
        });
        expect(created.secretRef).toBeTruthy();

        const read1 = await store.read(created.secretRef, 'token');
        expect(read1.payload).toEqual({
          kind: 'token',
          token: 'SECRET-TOKEN-VALUE-1',
        });

        await expect(
          store.read(created.secretRef, 'basic'),
        ).rejects.toBeInstanceOf(SecretPayloadInvalidError);

        const rotated = await store.rotateManaged!(created.secretRef, {
          kind: 'token',
          token: 'SECRET-TOKEN-VALUE-2',
        });
        expect(rotated.version).toBeGreaterThanOrEqual(2);

        const read2 = await store.read(created.secretRef, 'token');
        expect(read2.payload).toEqual({
          kind: 'token',
          token: 'SECRET-TOKEN-VALUE-2',
        });

        await store.deleteManaged!(created.secretRef);
        await expect(
          store.deleteManaged!(created.secretRef),
        ).resolves.toBeUndefined();
        await expect(
          store.read(created.secretRef, 'token'),
        ).rejects.toBeInstanceOf(SecretPayloadInvalidError);
      } finally {
        if (cleanup) await cleanup();
      }
    });
  });
}

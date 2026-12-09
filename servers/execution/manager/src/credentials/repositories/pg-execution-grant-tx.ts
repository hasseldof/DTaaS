import type { PoolClient } from 'pg';
import type { ExecutionGrantBindingRecord } from '../credentials.types.js';
import type { IExecutionGrantTxRepository } from '../interfaces/credential-unit-of-work.interface.js';
import { queryActiveBindingCount } from './pg-execution-grant-read.repository.js';

export function createPgExecutionGrantTx(
  client: PoolClient,
): IExecutionGrantTxRepository {
  return {
    async create(
      executionId: string,
      createdAt: Date,
      bindings: readonly ExecutionGrantBindingRecord[],
    ): Promise<void> {
      await client.query(
        `INSERT INTO execution_grant (execution_id, created_at) VALUES ($1, $2)`,
        [executionId, createdAt],
      );
      for (const binding of bindings) {
        await client.query(
          `
          INSERT INTO execution_grant_binding (
            execution_id, binding_key, credential_metadata_id, domain
          ) VALUES ($1, $2, $3, $4)
          `,
          [
            executionId,
            binding.bindingKey,
            binding.credentialMetadataId,
            binding.domain,
          ],
        );
      }
    },

    async revoke(executionId: string, revokedAt: Date): Promise<void> {
      await client.query(
        `
        UPDATE execution_grant
        SET revoked_at = COALESCE(revoked_at, $2)
        WHERE execution_id = $1
        `,
        [executionId, revokedAt],
      );
    },

    countActiveBindings: (credentialId) =>
      queryActiveBindingCount(client, credentialId),
  };
}

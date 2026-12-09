import type { PoolClient } from 'pg';
import type { ICredentialPurgeOutbox } from '../interfaces/credential-purge-queue.interface.js';

export const PG_CREDENTIAL_PURGE_OUTBOX_FACTORY = Symbol(
  'PG_CREDENTIAL_PURGE_OUTBOX_FACTORY',
);

export interface IPgCredentialPurgeOutboxFactory {
  createScopedOutbox(client: PoolClient): ICredentialPurgeOutbox;
}

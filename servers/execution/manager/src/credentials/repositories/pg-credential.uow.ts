import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Pool } from 'pg';
import { CREDENTIALS_PG_POOL } from '../../database/database.tokens.js';
import {
  requirePgPool,
  runInPgTransaction,
} from '../../database/pg-transaction.js';
import type {
  ICredentialTransaction,
  ICredentialUnitOfWork,
} from '../interfaces/credential-unit-of-work.interface.js';
import {
  type IPgCredentialPurgeOutboxFactory,
  PG_CREDENTIAL_PURGE_OUTBOX_FACTORY,
} from './pg-credential-outbox.interface.js';
import { createPgCredentialTx } from './pg-credential-tx.js';
import { createPgExecutionGrantTx } from './pg-execution-grant-tx.js';

@Injectable()
export default class PgCredentialUnitOfWork implements ICredentialUnitOfWork {
  constructor(
    @Inject(PG_CREDENTIAL_PURGE_OUTBOX_FACTORY)
    private readonly outboxFactory: IPgCredentialPurgeOutboxFactory,
    @Optional() @Inject(CREDENTIALS_PG_POOL) private readonly pool?: Pool,
  ) {}

  async run<T>(work: (tx: ICredentialTransaction) => Promise<T>): Promise<T> {
    const pool = requirePgPool(this.pool, 'Credentials');
    return runInPgTransaction(pool, (client) => {
      const tx: ICredentialTransaction = {
        credentials: createPgCredentialTx(client),
        grants: createPgExecutionGrantTx(client),
        purgeOutbox: this.outboxFactory.createScopedOutbox(client),
      };
      return work(tx);
    });
  }
}

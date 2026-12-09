import type { PoolClient } from 'pg';
import type { IExecutionOutbox } from '../interfaces/job-queue.interface.js';

export const PG_EXECUTION_OUTBOX_FACTORY = Symbol(
  'PG_EXECUTION_OUTBOX_FACTORY',
);

export interface IPgExecutionOutboxFactory {
  createScopedOutbox(client: PoolClient): IExecutionOutbox;
}

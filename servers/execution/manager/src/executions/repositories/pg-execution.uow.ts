import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { EXECUTIONS_PG_POOL } from '../../database/database.tokens.js';
import {
  requirePgPool,
  runInPgTransaction,
} from '../../database/pg-transaction.js';
import type {
  IExecutionAggregateTx,
  IExecutionTransaction,
  IExecutionUnitOfWork,
} from '../interfaces/execution-unit-of-work.interface.js';
import {
  finishExecutionAction,
  interruptExecutionAction,
  isActionAbortRequested,
  markActionAttemptedMutation,
  markActionReleaseRequested,
  recordActionScriptHandle,
  recordExecutionResource,
  startExecutionAction,
} from './pg-execution-actions.js';
import {
  activateStartingExecution,
  applyExecutionDecision,
  createStartingExecution,
  deleteUnactivatedExecution,
  loadExecutionForCommand,
  markExecutionDue,
  tryLoadExecutionForReconciliation,
} from './pg-execution-aggregate.js';
import {
  claimDueExecutionObservations,
  saveExecutionObservation,
} from './pg-execution-observations.js';
import {
  type IPgExecutionOutboxFactory,
  PG_EXECUTION_OUTBOX_FACTORY,
} from './pg-execution-outbox.interface.js';

function createPgExecutionAggregateTx(
  client: PoolClient,
): IExecutionAggregateTx {
  return {
    createStarting: (input) => createStartingExecution(client, input),
    activateStarting: (executionId) =>
      activateStartingExecution(client, executionId),
    deleteUnactivatedExecution: (executionId) =>
      deleteUnactivatedExecution(client, executionId),
    loadForCommand: (executionId) =>
      loadExecutionForCommand(client, executionId),
    tryLoadForReconciliation: (executionId) =>
      tryLoadExecutionForReconciliation(client, executionId),
    applyDecision: (view, plan, scheduledAction) =>
      applyExecutionDecision(client, view, plan, scheduledAction),
    markDue: (executionId) => markExecutionDue(client, executionId),

    startAction: (actionId) => startExecutionAction(client, actionId),
    finishAction: (input) => finishExecutionAction(client, input),
    interruptAction: (actionId) => interruptExecutionAction(client, actionId),
    isAbortRequested: (actionId) => isActionAbortRequested(client, actionId),
    markAttemptedMutation: (actionId) =>
      markActionAttemptedMutation(client, actionId),
    recordResource: (actionId, executionId, kind, platformHandle) =>
      recordExecutionResource(
        client,
        actionId,
        executionId,
        kind,
        platformHandle,
      ),
    recordScriptHandle: (actionId, platformHandle) =>
      recordActionScriptHandle(client, actionId, platformHandle),
    markReleaseRequested: (actionId, resourceIds) =>
      markActionReleaseRequested(client, actionId, resourceIds),

    saveObservation: (input) => saveExecutionObservation(client, input),
    claimDueObservations: (limit) =>
      claimDueExecutionObservations(client, limit),
  };
}

@Injectable()
export default class PgExecutionUnitOfWork implements IExecutionUnitOfWork {
  constructor(
    @Inject(PG_EXECUTION_OUTBOX_FACTORY)
    private readonly outboxFactory: IPgExecutionOutboxFactory,
    @Optional() @Inject(EXECUTIONS_PG_POOL) private readonly pool?: Pool,
  ) {}

  async run<T>(work: (tx: IExecutionTransaction) => Promise<T>): Promise<T> {
    const pool = requirePgPool(this.pool, 'Executions');
    return runInPgTransaction(pool, (client) => {
      const tx: IExecutionTransaction = {
        executions: createPgExecutionAggregateTx(client),
        outbox: this.outboxFactory.createScopedOutbox(client),
      };
      return work(tx);
    });
  }
}

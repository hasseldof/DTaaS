import { Module } from '@nestjs/common';
import { EXECUTION_EXISTENCE_CHECK } from '../credentials/credentials.tokens.js';
import { EXECUTION_PROVIDER_REFERENCE_CHECK } from '../provider-registry/provider-registry.tokens.js';
import ExecutionReferenceChecks from './execution-reference-checks.service.js';
import {
  EXECUTION_JOB_QUEUE,
  EXECUTION_READ_REPOSITORY,
  EXECUTION_UNIT_OF_WORK,
} from './executions.tokens.js';
import PgBossJobQueue from './queue/pg-boss-job.queue.js';
import { PG_EXECUTION_OUTBOX_FACTORY } from './repositories/pg-execution-outbox.interface.js';
import PgExecutionReadRepository from './repositories/pg-execution-read.repository.js';
import PgExecutionUnitOfWork from './repositories/pg-execution.uow.js';

@Module({
  providers: [
    PgBossJobQueue,
    {
      provide: EXECUTION_JOB_QUEUE,
      useExisting: PgBossJobQueue,
    },
    {
      provide: PG_EXECUTION_OUTBOX_FACTORY,
      useExisting: PgBossJobQueue,
    },
    PgExecutionReadRepository,
    {
      provide: EXECUTION_READ_REPOSITORY,
      useExisting: PgExecutionReadRepository,
    },
    PgExecutionUnitOfWork,
    {
      provide: EXECUTION_UNIT_OF_WORK,
      useExisting: PgExecutionUnitOfWork,
    },
    ExecutionReferenceChecks,
    {
      provide: EXECUTION_PROVIDER_REFERENCE_CHECK,
      useExisting: ExecutionReferenceChecks,
    },
    {
      provide: EXECUTION_EXISTENCE_CHECK,
      useExisting: ExecutionReferenceChecks,
    },
  ],
  exports: [
    EXECUTION_JOB_QUEUE,
    EXECUTION_READ_REPOSITORY,
    EXECUTION_UNIT_OF_WORK,
    EXECUTION_PROVIDER_REFERENCE_CHECK,
    EXECUTION_EXISTENCE_CHECK,
  ],
})
export default class ExecutionsPersistenceModule {}

import { Module } from '@nestjs/common';
import { EXECUTION_EXISTENCE_CHECK } from '../credentials/credentials.tokens.js';
import { EXECUTION_PROVIDER_REFERENCE_CHECK } from '../provider-registry/provider-registry.tokens.js';
import ExecutionReferenceChecks from './execution-reference-checks.service.js';
import {
  EXECUTION_FACT_RECORDER,
  EXECUTION_JOB_QUEUE,
  EXECUTION_REPOSITORY,
} from './executions.tokens.js';
import PgBossJobQueue from './queue/pg-boss-job.queue.js';
import PgExecutionFactRecorder from './repositories/pg-execution-fact.recorder.js';
import PgExecutionRepository from './repositories/pg-execution.repository.js';

@Module({
  providers: [
    PgBossJobQueue,
    {
      provide: EXECUTION_JOB_QUEUE,
      useExisting: PgBossJobQueue,
    },
    PgExecutionRepository,
    {
      provide: EXECUTION_REPOSITORY,
      useExisting: PgExecutionRepository,
    },
    PgExecutionFactRecorder,
    {
      provide: EXECUTION_FACT_RECORDER,
      useExisting: PgExecutionFactRecorder,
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
    PgBossJobQueue,
    EXECUTION_JOB_QUEUE,
    PgExecutionRepository,
    EXECUTION_REPOSITORY,
    PgExecutionFactRecorder,
    EXECUTION_FACT_RECORDER,
    ExecutionReferenceChecks,
    EXECUTION_PROVIDER_REFERENCE_CHECK,
    EXECUTION_EXISTENCE_CHECK,
  ],
})
export default class ExecutionsPersistenceModule {}

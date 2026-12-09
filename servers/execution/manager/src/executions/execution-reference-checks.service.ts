import { Inject, Injectable } from '@nestjs/common';
import type { IExecutionExistenceCheck } from '../credentials/interfaces/external-checks.interface.js';
import type { IExecutionProviderReferenceCheck } from '../provider-registry/interfaces/execution-provider-reference-check.interface.js';
import { EXECUTION_READ_REPOSITORY } from './executions.tokens.js';
import type { IExecutionReadRepository } from './interfaces/execution-read-repository.interface.js';

@Injectable()
export default class ExecutionReferenceChecks
  implements IExecutionProviderReferenceCheck, IExecutionExistenceCheck
{
  constructor(
    @Inject(EXECUTION_READ_REPOSITORY)
    private readonly readRepo: IExecutionReadRepository,
  ) {}

  hasActiveOrUnsettledExecutions(providerId: string): Promise<boolean> {
    return this.readRepo.hasActiveOrUnsettledForProvider(providerId);
  }

  exists(executionId: string): Promise<boolean> {
    return this.readRepo.exists(executionId);
  }
}

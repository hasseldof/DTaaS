import { Inject, Injectable } from '@nestjs/common';
import type { IExecutionExistenceCheck } from '../credentials/interfaces/external-checks.interface.js';
import type { IExecutionProviderReferenceCheck } from '../provider-registry/interfaces/execution-provider-reference-check.interface.js';
import { EXECUTION_REPOSITORY } from './executions.tokens.js';
import type { IExecutionRepository } from './interfaces/execution-repository.interface.js';

@Injectable()
export default class ExecutionReferenceChecks
  implements IExecutionProviderReferenceCheck, IExecutionExistenceCheck
{
  constructor(
    @Inject(EXECUTION_REPOSITORY)
    private readonly repo: IExecutionRepository,
  ) {}

  hasActiveOrUnsettledExecutions(providerId: string): Promise<boolean> {
    return this.repo.hasActiveOrUnsettledForProvider(providerId);
  }

  exists(executionId: string): Promise<boolean> {
    return this.repo.exists(executionId);
  }
}

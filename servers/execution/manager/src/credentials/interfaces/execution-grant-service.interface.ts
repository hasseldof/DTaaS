import type { CallerIdentity } from '../../auth/index.js';
import type { NormalizedDtConfig } from '../../dt-configuration/index.js';
import type {
  CreateGrantProviderInput,
  ExecutionGrantSummary,
  ResolvedSecrets,
} from '../credentials.types.js';

export interface IExecutionGrantService {
  createGrant(
    executionId: string,
    caller: CallerIdentity,
    config: NormalizedDtConfig,
    provider: CreateGrantProviderInput,
  ): Promise<ExecutionGrantSummary>;

  resolveForExecution(
    executionId: string,
    bindingKeys: readonly string[],
  ): Promise<ResolvedSecrets>;

  revokeGrant(executionId: string): Promise<void>;
}

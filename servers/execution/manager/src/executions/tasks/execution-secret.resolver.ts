import { Inject, Injectable } from '@nestjs/common';
import { describeError } from '../../common/errors/domain.error.js';
import {
  CredentialUnavailableError,
  EXECUTION_GRANT_SERVICE,
  type IExecutionGrantService,
  type ResolvedSecrets,
  SecretStoreUnavailableError,
} from '../../credentials/index.js';

export type SecretResolutionResult =
  | { readonly ok: true; readonly secrets: ResolvedSecrets }
  | {
      readonly ok: false;
      readonly status: 'unreachable' | 'failed';
      readonly reason: string;
      readonly detail: string;
    };

@Injectable()
export default class ExecutionSecretResolver {
  constructor(
    @Inject(EXECUTION_GRANT_SERVICE)
    private readonly executionGrantService: IExecutionGrantService,
  ) {}

  async resolve(
    executionId: string,
    bindingKeys: readonly string[],
  ): Promise<SecretResolutionResult> {
    try {
      const secrets = await this.executionGrantService.resolveForExecution(
        executionId,
        bindingKeys,
      );
      return { ok: true, secrets };
    } catch (error: unknown) {
      if (error instanceof SecretStoreUnavailableError) {
        return {
          ok: false,
          status: 'unreachable',
          reason: 'secret_store_unreachable',
          detail: error.message,
        };
      }
      if (error instanceof CredentialUnavailableError) {
        return {
          ok: false,
          status: 'failed',
          reason:
            error.domain === 'compute_provider'
              ? 'compute_provider_credential_unavailable'
              : 'credential_unavailable',
          detail: error.message,
        };
      }
      return {
        ok: false,
        status: 'unreachable',
        reason: 'secret_store_unreachable',
        detail: describeError(error),
      };
    }
  }
}

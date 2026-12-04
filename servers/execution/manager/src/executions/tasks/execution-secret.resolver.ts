import { Inject, Injectable } from '@nestjs/common';
import { describeError } from '../../common/errors/app.error.js';
import {
  CREDENTIAL_BROKER,
  CredentialUnavailableError,
  type ICredentialBroker,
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
    @Inject(CREDENTIAL_BROKER)
    private readonly credentialBroker: ICredentialBroker,
  ) {}

  async resolve(
    executionId: string,
    bindingKeys: readonly string[],
  ): Promise<SecretResolutionResult> {
    try {
      const secrets = await this.credentialBroker.resolveForExecution(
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

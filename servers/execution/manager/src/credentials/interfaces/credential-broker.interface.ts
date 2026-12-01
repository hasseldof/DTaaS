import type { CallerIdentity } from '../../auth/index.js';
import type { NormalizedDtConfig } from '../../dt-configuration/index.js';
import type {
  CreateGrantProviderInput,
  CredentialScope,
  ExecutionGrantSummary,
  ResolvedSecrets,
} from '../credentials.types.js';

export interface ICredentialBroker {
  validateComputeProviderCredential(
    scope: CredentialScope,
    credentialMetadataId: string,
  ): Promise<void>;
  resolveConfiguredCredentialId(
    scope: CredentialScope,
    credentialName: string,
  ): Promise<string>;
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

import type { CredentialScope } from '../credentials.types.js';

export interface ICredentialLookup {
  validateComputeProviderCredential(
    scope: CredentialScope,
    credentialMetadataId: string,
  ): Promise<void>;

  resolveConfiguredCredentialId(
    scope: CredentialScope,
    credentialName: string,
  ): Promise<string>;
}

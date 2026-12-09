import { Inject, Injectable } from '@nestjs/common';
import {
  ConfiguredCredentialNotFoundError,
  CredentialBindingError,
} from './credentials.errors.js';
import { CREDENTIAL_READ_REPOSITORY } from './credentials.tokens.js';
import type { CredentialScope } from './credentials.types.js';
import type { ICredentialLookup } from './interfaces/credential-lookup.interface.js';
import type { ICredentialReadRepository } from './interfaces/credential-read-repository.interface.js';

@Injectable()
export default class CredentialLookupService implements ICredentialLookup {
  constructor(
    @Inject(CREDENTIAL_READ_REPOSITORY)
    private readonly credentialReadRepo: ICredentialReadRepository,
  ) {}

  async validateComputeProviderCredential(
    scope: CredentialScope,
    credentialMetadataId: string,
  ): Promise<void> {
    const meta = await this.credentialReadRepo.findById(credentialMetadataId);
    if (!meta || meta.deletingAt !== null) {
      throw new CredentialBindingError(
        'not_found',
        'Referenced compute-provider credential does not exist or is being deleted',
      );
    }
    if (meta.ownerType !== scope.ownerType || meta.ownerId !== scope.ownerId) {
      throw new CredentialBindingError(
        'scope_mismatch',
        'Referenced compute-provider credential is not accessible in this scope',
      );
    }
    if (meta.domain !== 'compute_provider') {
      throw new CredentialBindingError(
        'domain_mismatch',
        `Credential "${meta.name}" has domain "${meta.domain}", expected "compute_provider"`,
      );
    }
  }

  async resolveConfiguredCredentialId(
    scope: CredentialScope,
    credentialName: string,
  ): Promise<string> {
    const meta = await this.credentialReadRepo.findActiveByName(
      scope.ownerType,
      scope.ownerId,
      credentialName,
    );
    if (!meta) {
      throw new ConfiguredCredentialNotFoundError(
        credentialName,
        scope.ownerType,
      );
    }
    return meta.id;
  }
}

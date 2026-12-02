import { Inject, Injectable } from '@nestjs/common';
import type { IComputeProviderCredentialCheck } from '../credentials/interfaces/external-checks.interface.js';
import type { IComputeProviderRepository } from './interfaces/compute-provider-repository.interface.js';
import { COMPUTE_PROVIDER_REPOSITORY } from './provider-registry.tokens.js';

@Injectable()
export default class ComputeProviderCredentialCheck implements IComputeProviderCredentialCheck {
  constructor(
    @Inject(COMPUTE_PROVIDER_REPOSITORY)
    private readonly repo: IComputeProviderRepository,
  ) {}

  isCredentialReferenced(credentialMetadataId: string): Promise<boolean> {
    return this.repo.existsByCredentialId(credentialMetadataId);
  }
}

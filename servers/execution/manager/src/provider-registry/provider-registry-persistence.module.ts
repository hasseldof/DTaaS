import { Module } from '@nestjs/common';
import { COMPUTE_PROVIDER_CREDENTIAL_CHECK } from '../credentials/credentials.tokens.js';
import ComputeProviderCredentialCheck from './compute-provider-credential-check.service.js';
import { COMPUTE_PROVIDER_REPOSITORY } from './provider-registry.tokens.js';
import PgComputeProviderRepository from './repositories/pg-compute-provider.repository.js';

@Module({
  providers: [
    PgComputeProviderRepository,
    {
      provide: COMPUTE_PROVIDER_REPOSITORY,
      useExisting: PgComputeProviderRepository,
    },
    ComputeProviderCredentialCheck,
    {
      provide: COMPUTE_PROVIDER_CREDENTIAL_CHECK,
      useExisting: ComputeProviderCredentialCheck,
    },
  ],
  exports: [
    PgComputeProviderRepository,
    COMPUTE_PROVIDER_REPOSITORY,
    ComputeProviderCredentialCheck,
    COMPUTE_PROVIDER_CREDENTIAL_CHECK,
  ],
})
export default class ProviderRegistryPersistenceModule {}

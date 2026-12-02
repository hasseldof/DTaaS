import { Module } from '@nestjs/common';
import DtaasAuthModule from '../auth/auth.module.js';
import CredentialsModule from '../credentials/credentials.module.js';
import ComputeProvidersController from './compute-providers.controller.js';
import ComputeProvidersService from './compute-providers.service.js';
import ProviderRegistryPersistenceModule from './provider-registry-persistence.module.js';
import { COMPUTE_PROVIDER_REGISTRY } from './provider-registry.tokens.js';

@Module({
  imports: [
    DtaasAuthModule,
    ProviderRegistryPersistenceModule,
    CredentialsModule,
  ],
  controllers: [ComputeProvidersController],
  providers: [
    ComputeProvidersService,
    {
      provide: COMPUTE_PROVIDER_REGISTRY,
      useExisting: ComputeProvidersService,
    },
  ],
  exports: [
    ProviderRegistryPersistenceModule,
    COMPUTE_PROVIDER_REGISTRY,
    ComputeProvidersService,
  ],
})
export default class ProviderRegistryModule {}

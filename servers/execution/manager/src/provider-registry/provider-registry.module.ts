import { Module } from '@nestjs/common';
import DtaasAuthModule from '../auth/auth.module.js';
import CredentialsModule from '../credentials/credentials.module.js';
import ExecutionsPersistenceModule from '../executions/executions-persistence.module.js';
import ComputeProvidersController from './compute-providers.controller.js';
import ComputeProvidersService from './compute-providers.service.js';
import ProviderRegistryPersistenceModule from './provider-registry-persistence.module.js';
import {
  COMPUTE_PROVIDER_CONFIG_SYNC,
  COMPUTE_PROVIDER_REGISTRY,
} from './provider-registry.tokens.js';

@Module({
  imports: [
    DtaasAuthModule,
    ProviderRegistryPersistenceModule,
    CredentialsModule,
    ExecutionsPersistenceModule,
  ],
  controllers: [ComputeProvidersController],
  providers: [
    ComputeProvidersService,
    {
      provide: COMPUTE_PROVIDER_REGISTRY,
      useExisting: ComputeProvidersService,
    },
    {
      provide: COMPUTE_PROVIDER_CONFIG_SYNC,
      useExisting: ComputeProvidersService,
    },
  ],
  exports: [COMPUTE_PROVIDER_REGISTRY, COMPUTE_PROVIDER_CONFIG_SYNC],
})
export default class ProviderRegistryModule {}

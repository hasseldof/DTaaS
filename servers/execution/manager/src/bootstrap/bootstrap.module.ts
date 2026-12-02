import { Module } from '@nestjs/common';
import CredentialsModule from '../credentials/credentials.module.js';
import ProviderRegistryModule from '../provider-registry/provider-registry.module.js';
import BootstrapSyncService from './bootstrap-sync.service.js';

@Module({
  imports: [CredentialsModule, ProviderRegistryModule],
  providers: [BootstrapSyncService],
  exports: [BootstrapSyncService],
})
export default class BootstrapModule {}

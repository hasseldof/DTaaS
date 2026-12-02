import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import { CredentialsService } from '../credentials/index.js';
import { ComputeProvidersService } from '../provider-registry/index.js';

@Injectable()
export default class BootstrapSyncService implements OnApplicationBootstrap {
  constructor(
    private readonly credentialsService: CredentialsService,
    private readonly providersService: ComputeProvidersService,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const hasCredsFile = this.config.getCredentials().file !== undefined;
    const hasProvidersFile =
      this.config.getProviderRegistry().file !== undefined;
    if (!hasCredsFile && !hasProvidersFile) return;

    await this.runSync();
  }

  async runSync(): Promise<void> {
    if (this.config.getCredentials().file !== undefined) {
      const removedComputeProviderCredIds =
        await this.credentialsService.syncConfiguredCredentials();
      if (removedComputeProviderCredIds.length > 0) {
        await this.providersService.disableByDeletedCredentials(
          removedComputeProviderCredIds,
        );
      }
    }
    if (this.config.getProviderRegistry().file !== undefined) {
      await this.providersService.syncConfiguredProviders();
    }
  }
}

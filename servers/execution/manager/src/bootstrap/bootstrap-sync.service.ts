import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import {
  CREDENTIAL_CONFIG_SYNC,
  type ICredentialConfigSync,
} from '../credentials/index.js';
import {
  COMPUTE_PROVIDER_CONFIG_SYNC,
  type IComputeProviderConfigSync,
} from '../provider-registry/index.js';

@Injectable()
export default class BootstrapSyncService implements OnApplicationBootstrap {
  constructor(
    @Inject(CREDENTIAL_CONFIG_SYNC)
    private readonly credentialConfigSync: ICredentialConfigSync,
    @Inject(COMPUTE_PROVIDER_CONFIG_SYNC)
    private readonly providerConfigSync: IComputeProviderConfigSync,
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
        await this.credentialConfigSync.syncConfiguredCredentials();
      if (removedComputeProviderCredIds.length > 0) {
        await this.providerConfigSync.disableByDeletedCredentials(
          removedComputeProviderCredIds,
        );
      }
    }
    if (this.config.getProviderRegistry().file !== undefined) {
      await this.providerConfigSync.syncConfiguredProviders();
    }
  }
}

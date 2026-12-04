import { Module } from '@nestjs/common';
import DtaasAuthModule from '../auth/auth.module.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import ExecutionsPersistenceModule from '../executions/executions-persistence.module.js';
import ProviderRegistryPersistenceModule from '../provider-registry/provider-registry-persistence.module.js';
import CredentialBrokerService from './credential-broker.service.js';
import CredentialPurgeWorker from './credential-purge.worker.js';
import CredentialsController from './credentials.controller.js';
import CredentialsService from './credentials.service.js';
import {
  CREDENTIAL_BROKER,
  CREDENTIAL_PURGE_QUEUE,
  CREDENTIAL_REPOSITORY,
  SECRET_STORE,
} from './credentials.tokens.js';
import OrphanGrantReaper from './orphan-grant.reaper.js';
import PgBossCredentialPurgeQueue from './queue/pg-boss-credential-purge.queue.js';
import PgCredentialRepository from './repositories/pg-credential.repository.js';
import InMemorySecretStore from './stores/in-memory-secret.store.js';
import OpenBaoSecretStore from './stores/openbao-secret.store.js';

@Module({
  imports: [
    DtaasAuthModule,
    ProviderRegistryPersistenceModule,
    ExecutionsPersistenceModule,
  ],
  controllers: [CredentialsController],
  providers: [
    {
      provide: SECRET_STORE,
      inject: [CONFIG_SERVICE],
      useFactory: (config: IConfig) => {
        const creds = config.getCredentials();
        if (creds.storeKind === 'memory') {
          return new InMemorySecretStore();
        }
        return new OpenBaoSecretStore(creds.openbao);
      },
    },
    PgCredentialRepository,
    {
      provide: CREDENTIAL_REPOSITORY,
      useExisting: PgCredentialRepository,
    },
    PgBossCredentialPurgeQueue,
    {
      provide: CREDENTIAL_PURGE_QUEUE,
      useExisting: PgBossCredentialPurgeQueue,
    },
    CredentialsService,
    CredentialBrokerService,
    {
      provide: CREDENTIAL_BROKER,
      useExisting: CredentialBrokerService,
    },
    CredentialPurgeWorker,
    OrphanGrantReaper,
  ],
  exports: [
    SECRET_STORE,
    CREDENTIAL_BROKER,
    CredentialsService,
    CredentialBrokerService,
  ],
})
export default class CredentialsModule {}

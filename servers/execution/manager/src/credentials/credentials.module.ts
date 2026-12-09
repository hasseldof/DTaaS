import { Module } from '@nestjs/common';
import DtaasAuthModule from '../auth/auth.module.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import ExecutionsPersistenceModule from '../executions/executions-persistence.module.js';
import ProviderRegistryPersistenceModule from '../provider-registry/provider-registry-persistence.module.js';
import CredentialLookupService from './credential-lookup.service.js';
import CredentialPurgeWorker from './credential-purge.worker.js';
import CredentialsController from './credentials.controller.js';
import CredentialsService from './credentials.service.js';
import {
  CREDENTIAL_CONFIG_SYNC,
  CREDENTIAL_LOOKUP,
  CREDENTIAL_PURGE_QUEUE,
  CREDENTIAL_READ_REPOSITORY,
  CREDENTIAL_UNIT_OF_WORK,
  EXECUTION_GRANT_READ_REPOSITORY,
  EXECUTION_GRANT_SERVICE,
  SECRET_STORE,
} from './credentials.tokens.js';
import ExecutionGrantService from './execution-grant.service.js';
import OrphanGrantScheduler from './orphan-grant.scheduler.js';
import PgBossCredentialPurgeQueue from './queue/pg-boss-credential-purge.queue.js';
import { PG_CREDENTIAL_PURGE_OUTBOX_FACTORY } from './repositories/pg-credential-outbox.interface.js';
import PgCredentialReadRepository from './repositories/pg-credential-read.repository.js';
import PgCredentialUnitOfWork from './repositories/pg-credential.uow.js';
import PgExecutionGrantReadRepository from './repositories/pg-execution-grant-read.repository.js';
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
    PgCredentialReadRepository,
    {
      provide: CREDENTIAL_READ_REPOSITORY,
      useExisting: PgCredentialReadRepository,
    },
    PgExecutionGrantReadRepository,
    {
      provide: EXECUTION_GRANT_READ_REPOSITORY,
      useExisting: PgExecutionGrantReadRepository,
    },
    PgBossCredentialPurgeQueue,
    {
      provide: CREDENTIAL_PURGE_QUEUE,
      useExisting: PgBossCredentialPurgeQueue,
    },
    {
      provide: PG_CREDENTIAL_PURGE_OUTBOX_FACTORY,
      useExisting: PgBossCredentialPurgeQueue,
    },
    PgCredentialUnitOfWork,
    {
      provide: CREDENTIAL_UNIT_OF_WORK,
      useExisting: PgCredentialUnitOfWork,
    },
    CredentialsService,
    {
      provide: CREDENTIAL_CONFIG_SYNC,
      useExisting: CredentialsService,
    },
    ExecutionGrantService,
    {
      provide: EXECUTION_GRANT_SERVICE,
      useExisting: ExecutionGrantService,
    },
    CredentialLookupService,
    {
      provide: CREDENTIAL_LOOKUP,
      useExisting: CredentialLookupService,
    },
    CredentialPurgeWorker,
    OrphanGrantScheduler,
  ],
  exports: [
    SECRET_STORE,
    EXECUTION_GRANT_SERVICE,
    CREDENTIAL_LOOKUP,
    CREDENTIAL_CONFIG_SYNC,
  ],
})
export default class CredentialsModule {}

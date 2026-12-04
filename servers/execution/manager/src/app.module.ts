import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AssetsModule } from './assets/index.js';
import DtaasAuthModule from './auth/auth.module.js';
import BootstrapModule from './bootstrap/bootstrap.module.js';
import ProblemDetailsFilter from './common/errors/problem-details.filter.js';
import ConfigModule from './config/config.module.js';
import { CredentialsModule } from './credentials/index.js';
import DatabaseModule from './database/database.module.js';
import {
  DT_CONFIGURATION_INTERPRETER,
  DtConfigurationInterpreter,
} from './dt-configuration/index.js';
import HealthModule from './health/health.module.js';
import { MqttModule } from './mqtt/index.js';
import { ProviderAdaptersModule } from './provider-adapters/index.js';
import { ProviderRegistryModule } from './provider-registry/index.js';

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    DtaasAuthModule,
    CredentialsModule,
    ProviderRegistryModule,
    BootstrapModule,
    AssetsModule,
    ProviderAdaptersModule,
    MqttModule,
    HealthModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
    {
      provide: DT_CONFIGURATION_INTERPRETER,
      useFactory: () => new DtConfigurationInterpreter(),
    },
  ],
  exports: [DT_CONFIGURATION_INTERPRETER],
})
export default class AppModule {}

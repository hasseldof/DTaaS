import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AssetsModule } from './assets/index.js';
import DtaasAuthModule from './auth/auth.module.js';
import BootstrapModule from './bootstrap/bootstrap.module.js';
import ProblemDetailsFilter from './common/errors/problem-details.filter.js';
import ConfigModule from './config/config.module.js';
import { CredentialsModule } from './credentials/index.js';
import DatabaseModule from './database/database.module.js';
import { ExecutionsModule } from './executions/index.js';
import HealthModule from './health/health.module.js';
import { MqttModule } from './mqtt/index.js';
import OpenApiModule from './openapi/openapi.module.js';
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
    ExecutionsModule,
    OpenApiModule,
    HealthModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: ProblemDetailsFilter }],
})
export default class AppModule {}

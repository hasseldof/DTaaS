import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import DtaasAuthModule from './auth/auth.module.js';
import ProblemDetailsFilter from './common/errors/problem-details.filter.js';
import { CLOCK_TOKEN, SystemClock } from './common/utils/clock.js';
import ConfigModule from './config/config.module.js';
import DatabaseModule from './database/database.module.js';
import {
  DT_CONFIGURATION_INTERPRETER,
  DtConfigurationInterpreter,
} from './dt-configuration/index.js';
import HealthModule from './health/health.module.js';

@Module({
  imports: [ConfigModule, DatabaseModule, DtaasAuthModule, HealthModule],
  providers: [
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
    { provide: CLOCK_TOKEN, useClass: SystemClock },
    {
      provide: DT_CONFIGURATION_INTERPRETER,
      useFactory: () => new DtConfigurationInterpreter(),
    },
  ],
  exports: [DT_CONFIGURATION_INTERPRETER],
})
export default class AppModule {}

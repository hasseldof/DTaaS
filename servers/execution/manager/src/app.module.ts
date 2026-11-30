import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import ProblemDetailsFilter from './common/errors/problem-details.filter.js';
import { CLOCK_TOKEN, SystemClock } from './common/utils/clock.js';
import ConfigModule from './config/config.module.js';
import DatabaseModule from './database/database.module.js';
import HealthModule from './health/health.module.js';

@Module({
  imports: [ConfigModule, DatabaseModule, HealthModule],
  providers: [
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
    { provide: CLOCK_TOKEN, useClass: SystemClock },
  ],
})
export default class AppModule {}

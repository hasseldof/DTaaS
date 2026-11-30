import { Module } from '@nestjs/common';
import HealthController from './health.controller.js';
import { READINESS_CHECKS } from './readiness-check.interface.js';

@Module({
  controllers: [HealthController],
  providers: [{ provide: READINESS_CHECKS, useValue: [] }],
})
export default class HealthModule {}

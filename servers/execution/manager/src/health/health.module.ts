import { Module } from '@nestjs/common';
import CredentialsModule from '../credentials/credentials.module.js';
import HealthController from './health.controller.js';
import { READINESS_CHECKS } from './readiness-check.interface.js';

@Module({
  imports: [CredentialsModule],
  controllers: [HealthController],
  providers: [{ provide: READINESS_CHECKS, useValue: [] }],
})
export default class HealthModule {}

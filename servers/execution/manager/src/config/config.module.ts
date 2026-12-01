import { Global, Module } from '@nestjs/common';
import { CLOCK_TOKEN, SystemClock } from '../common/utils/clock.js';
import { CONFIG_SERVICE } from './config.interface.js';
import ConfigService from './config.service.js';

@Global()
@Module({
  providers: [
    ConfigService,
    { provide: CONFIG_SERVICE, useExisting: ConfigService },
    { provide: CLOCK_TOKEN, useClass: SystemClock },
  ],
  exports: [ConfigService, CONFIG_SERVICE, CLOCK_TOKEN],
})
export default class ConfigModule {}

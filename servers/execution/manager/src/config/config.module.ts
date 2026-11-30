import { Global, Module } from '@nestjs/common';
import { CONFIG_SERVICE } from './config.interface.js';
import ConfigService from './config.service.js';

@Global()
@Module({
  providers: [
    ConfigService,
    { provide: CONFIG_SERVICE, useExisting: ConfigService },
  ],
  exports: [ConfigService, CONFIG_SERVICE],
})
export default class ConfigModule {}

import { Global, Module } from '@nestjs/common';
import { CLOCK_TOKEN, SystemClock } from '../common/utils/clock.js';
import {
  DT_CONFIGURATION_INTERPRETER,
  DtConfigurationInterpreter,
} from '../dt-configuration/index.js';
import { CONFIG_SERVICE } from './config.interface.js';
import ConfigService from './config.service.js';

@Global()
@Module({
  providers: [
    { provide: ConfigService, useFactory: () => new ConfigService() },
    { provide: CONFIG_SERVICE, useExisting: ConfigService },
    { provide: CLOCK_TOKEN, useClass: SystemClock },
    {
      provide: DT_CONFIGURATION_INTERPRETER,
      useFactory: () => new DtConfigurationInterpreter(),
    },
  ],
  exports: [
    ConfigService,
    CONFIG_SERVICE,
    CLOCK_TOKEN,
    DT_CONFIGURATION_INTERPRETER,
  ],
})
export default class ConfigModule {}

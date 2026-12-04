import { Controller, Get, Inject } from '@nestjs/common';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import {
  DT_CONFIGURATION_INTERPRETER,
  type IDtConfigurationInterpreter,
} from '../dt-configuration/index.js';
import { buildOpenApiDocument } from './openapi.document.js';

@Controller('openapi.json')
export default class OpenApiController {
  constructor(
    @Inject(DT_CONFIGURATION_INTERPRETER)
    private readonly interpreter: IDtConfigurationInterpreter,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
  ) {}

  @Get()
  getDocument(): Record<string, unknown> {
    return buildOpenApiDocument(
      this.interpreter,
      this.config.getServer().routePrefix,
    );
  }
}

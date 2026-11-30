import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { pathToFileURL } from 'node:url';
import AppModule from './app.module.js';
import yamlBodyMiddleware from './common/middleware/yaml-body.middleware.js';
import resolveConfigPath, { CONFIG_PATH_VARIABLE } from './config/cli.js';
import type { IConfig } from './config/config.interface.js';
import ConfigService from './config/config.service.js';

export function configureExecutionManagerApp(
  app: INestApplication,
  config: IConfig,
): void {
  app.use(yamlBodyMiddleware);
  const routePrefix = config.getServer().routePrefix;
  if (routePrefix !== '') {
    app.setGlobalPrefix(routePrefix, {
      exclude: ['health/live', 'health/ready'],
    });
  }
}

export async function createExecutionManagerApp(
  config: IConfig,
): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule);
  configureExecutionManagerApp(app, config);
  return app;
}

function isEntrypoint(): boolean {
  const entrypoint = process.argv[1];
  return (
    entrypoint !== undefined &&
    import.meta.url === pathToFileURL(entrypoint).href
  );
}

async function bootstrap(): Promise<void> {
  const configPath = resolveConfigPath(process.argv);
  if (configPath !== undefined) {
    process.env[CONFIG_PATH_VARIABLE] = configPath;
  }

  const startupConfig = new ConfigService();
  const app = await createExecutionManagerApp(startupConfig);
  app.enableShutdownHooks();
  const server = startupConfig.getServer();
  await app.listen(server.port, server.hostname);
}

if (isEntrypoint()) {
  await bootstrap();
}

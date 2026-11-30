import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { loadAll } from 'js-yaml';
import { CONFIG_PATH_VARIABLE } from './cli.js';
import type { IConfig } from './config.interface.js';
import { isPlainObject } from './config.parsers.js';
import { parseExecutionManagerConfig } from './config.schema.js';
import type {
  AssetsSettings,
  AuthSettings,
  CredentialsSettings,
  DatabaseSettings,
  ExecutionManagerSettings,
  ExecutionsSettings,
  MqttSettings,
  ProviderRegistrySettings,
  ServerSettings,
} from './config.types.js';

function loadYamlObject(configPath?: string): Record<string, unknown> {
  const effectivePath = (
    configPath ?? process.env[CONFIG_PATH_VARIABLE]
  )?.trim();
  if (!effectivePath) {
    return {};
  }
  const resolved = path.resolve(effectivePath);
  const content = readFileSync(resolved, 'utf8');
  const docs = loadAll(content);
  if (docs.length > 1) {
    throw new Error(
      `Execution manager config file must contain a single YAML document: ${resolved}`,
    );
  }
  const parsed = docs[0];
  if (parsed === undefined || parsed === null) {
    return {};
  }
  if (!isPlainObject(parsed)) {
    throw new Error(
      `Execution manager config file must be a YAML mapping: ${resolved}`,
    );
  }
  return parsed;
}

@Injectable()
export default class ConfigService implements IConfig {
  private readonly settings: ExecutionManagerSettings;

  constructor(configPath?: string) {
    const fileConfig = loadYamlObject(configPath);
    this.settings = parseExecutionManagerConfig(fileConfig);
  }

  getAll(): ExecutionManagerSettings {
    return this.settings;
  }

  getServer(): ServerSettings {
    return this.settings.server;
  }

  getDatabase(): DatabaseSettings {
    return this.settings.database;
  }

  getAuth(): AuthSettings {
    return this.settings.auth;
  }

  getCredentials(): CredentialsSettings {
    return this.settings.credentials;
  }

  getProviderRegistry(): ProviderRegistrySettings {
    return this.settings.providerRegistry;
  }

  getExecutions(): ExecutionsSettings {
    return this.settings.executions;
  }

  getAssets(): AssetsSettings {
    return this.settings.assets;
  }

  getMqtt(): MqttSettings {
    return this.settings.mqtt;
  }
}

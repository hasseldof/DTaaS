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

export const CONFIG_SERVICE = Symbol('CONFIG_SERVICE');

export interface IConfig {
  getAll(): ExecutionManagerSettings;
  getServer(): ServerSettings;
  getDatabase(): DatabaseSettings;
  getAuth(): AuthSettings;
  getCredentials(): CredentialsSettings;
  getProviderRegistry(): ProviderRegistrySettings;
  getExecutions(): ExecutionsSettings;
  getAssets(): AssetsSettings;
  getMqtt(): MqttSettings;
}

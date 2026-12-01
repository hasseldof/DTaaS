export { ConfigurationValidationError } from './errors.js';
export type { ConfigurationIssue } from './errors.js';
export {
  DT_CONFIGURATION_INTERPRETER,
  type IDtConfigSchemaParser,
  type IDtConfigurationInterpreter,
} from './interfaces/dt-configuration-interpreter.interface.js';
export { default as DtConfigurationInterpreter } from './interpreter.js';
export type {
  AssetType,
  ComputeProviderPin,
  ComputeSpec,
  ConfigScope,
  CredentialRef,
  ExecutionMode,
  ExecutionTimeouts,
  GitLabOptions,
  GitStoreLocator,
  HttpStoreLocator,
  InlineStoreLocator,
  LifecycleCommands,
  LinkedAssetSource,
  NormalizedDtConfig,
  RequestedPlatform,
  ResourceLimits,
  RuntimeConnection,
  RuntimeConnectionOrigin,
  S3StoreLocator,
  StagedArtifact,
  StagedArtifactSource,
} from './model.js';
export { default as AlphaDtConfigParser } from './schemas/alpha-0.1.parser.js';

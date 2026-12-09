export { default as ComputeProvidersService } from './compute-providers.service.js';
export {
  createComputeProviderDtoSchema,
  updateComputeProviderDtoSchema,
} from './dto/compute-providers.dto.js';
export type { IComputeProviderConfigSync } from './interfaces/compute-provider-config-sync.interface.js';
export type {
  IComputeProviderRegistry,
  PlacementRequest,
} from './interfaces/compute-provider-registry.interface.js';
export type {
  IComputeProviderRepository,
  InsertComputeProviderInput,
  ProviderListScope,
  SyncComputeProviderInput,
} from './interfaces/compute-provider-repository.interface.js';
export type { IExecutionProviderReferenceCheck } from './interfaces/execution-provider-reference-check.interface.js';
export { evaluatePlacement } from './placement.evaluator.js';
export {
  ComputeProviderAlreadyExistsError,
  ComputeProviderNotFoundError,
} from './provider-registry.errors.js';
export { default as ProviderRegistryModule } from './provider-registry.module.js';
export {
  COMPUTE_PROVIDER_CONFIG_SYNC,
  COMPUTE_PROVIDER_REGISTRY,
  COMPUTE_PROVIDER_REPOSITORY,
  EXECUTION_PROVIDER_REFERENCE_CHECK,
} from './provider-registry.tokens.js';
export type {
  ComputeProviderPatch,
  ComputeProviderRecord,
  ComputeProviderSnapshot,
  ConfiguredComputeProviderEntry,
  DockerProviderConfig,
  GitLabProviderConfig,
  ProviderCapabilitiesMeta,
  ProviderConfig,
  ProviderDefaultLimits,
  ProviderKind,
  ProviderManagedBy,
  ProviderStatus,
} from './provider-registry.types.js';

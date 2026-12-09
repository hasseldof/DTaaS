import type { ProviderKind } from '../../provider-registry/index.js';
import type {
  ObservationResult,
  ProviderCapabilities,
  ProviderObserveContext,
  ProviderReleaseContext,
  ProviderScriptContext,
  ProviderStartContext,
  ProviderStartResult,
  ProviderStopContext,
  ReleaseResult,
  ScriptRunResult,
  StopResult,
} from '../provider-adapters.types.js';

export interface IComputeProviderAdapter {
  readonly kind: ProviderKind;
  readonly capabilities: ProviderCapabilities;
  start(ctx: ProviderStartContext): Promise<ProviderStartResult>;
  observe(ctx: ProviderObserveContext): Promise<ObservationResult>;
  runScript?(ctx: ProviderScriptContext): Promise<ScriptRunResult>;
  stop(ctx: ProviderStopContext): Promise<StopResult>;
  release(ctx: ProviderReleaseContext): Promise<ReleaseResult>;
}

export interface IProviderCapabilitiesLookup {
  getCapabilities(kind: ProviderKind): ProviderCapabilities;
}

export interface IComputeProviderAdapterRegistry {
  get(kind: ProviderKind): IComputeProviderAdapter;
}

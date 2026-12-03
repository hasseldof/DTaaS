import type { ResolvedSecrets } from '../credentials/credentials.types.js';
import type { NormalizedDtConfig } from '../dt-configuration/model.js';
import type { ComputeProviderSnapshot } from '../provider-registry/provider-registry.types.js';

export interface ProviderCapabilities {
  readonly supportsContinuous: boolean;
  readonly supportsLifecycleScripts: boolean;
  readonly supportsResourceLimits: boolean;
}

export type ResourceKind =
  'DOCKER_CONTAINER' | 'DOCKER_NETWORK' | 'GITLAB_PIPELINE';

export interface ProviderResourceRef {
  readonly kind: ResourceKind;
  readonly platformHandle: string;
}

export interface ObservationOutputChunk {
  readonly source: string;
  readonly content: string;
}

export interface ProviderStartContext {
  readonly executionId: string;
  readonly config: NormalizedDtConfig;
  readonly snapshot: ComputeProviderSnapshot;
  readonly secrets: ResolvedSecrets;
  readonly resources: readonly ProviderResourceRef[];
  readonly priorAttemptedMutation: boolean;
  readonly firstAttemptAt: Date;
  readonly signal?: AbortSignal;
  markAttemptedMutation(): Promise<void>;
  recordResource(kind: ResourceKind, platformHandle: string): Promise<void>;
}

export type ProviderStartResult =
  | { readonly outcome: 'started'; readonly phase: 'pending' | 'running' }
  | { readonly outcome: 'unreachable'; readonly detail: string }
  | {
      readonly outcome: 'failed';
      readonly reason:
        'start_failed' | 'compute_provider_credential_unavailable';
      readonly detail: string;
    };

export interface ProviderObserveContext {
  readonly executionId: string;
  readonly config: NormalizedDtConfig;
  readonly snapshot: ComputeProviderSnapshot;
  readonly secrets: ResolvedSecrets;
  readonly resources: readonly ProviderResourceRef[];
  readonly logCursor?: string | null;
  readonly unconfirmedScriptHandles: readonly string[];
  readonly signal?: AbortSignal;
}

export type ObservedEndReason =
  | 'exited'
  | 'exited_nonzero'
  | 'out_of_memory'
  | 'platform_time_limit'
  | 'cancelled_externally'
  | 'environment_gone'
  | 'continuous_ended'
  | 'start_failed';

export type ObservationResult =
  | {
      readonly isReachable: true;
      readonly observedStatus: 'pending' | 'running' | 'ended' | 'gone';
      readonly executeStartedAt?: Date;
      readonly exitCode?: number;
      readonly endReason?: ObservedEndReason;
      readonly platformDetail?: string;
      readonly outputChunks: readonly ObservationOutputChunk[];
      readonly updatedLogCursor?: string | null;
      readonly activeLifecycleScriptHandles: readonly string[];
    }
  | {
      readonly isReachable: false;
      readonly failureReason:
        'unreachable' | 'compute_provider_credential_unavailable';
      readonly platformDetail: string;
      readonly permanent?: boolean;
    };

export interface ProviderScriptContext {
  readonly executionId: string;
  readonly phase: 'save' | 'terminate';
  readonly command: readonly string[];
  readonly config: NormalizedDtConfig;
  readonly snapshot: ComputeProviderSnapshot;
  readonly secrets: ResolvedSecrets;
  readonly resources: readonly ProviderResourceRef[];
  readonly signal?: AbortSignal;
  recordScriptHandle(platformHandle: string): Promise<void>;
}

export type ScriptRunResult =
  | {
      readonly outcome: 'completed';
      readonly exitCode: number;
      readonly output: string;
    }
  | { readonly outcome: 'unreachable'; readonly detail: string }
  | {
      readonly outcome: 'failed';
      readonly reason:
        'start_failed' | 'compute_provider_credential_unavailable';
      readonly detail: string;
    };

export interface ProviderStopContext {
  readonly executionId: string;
  readonly config: NormalizedDtConfig;
  readonly snapshot: ComputeProviderSnapshot;
  readonly secrets: ResolvedSecrets;
  readonly resources: readonly ProviderResourceRef[];
  readonly priorProvisionSucceeded: boolean;
  readonly firstAttemptAt: Date;
  readonly stopTimeoutSec: number;
  readonly signal?: AbortSignal;
  recordResource(kind: ResourceKind, platformHandle: string): Promise<void>;
}

export type StopResult =
  | { readonly outcome: 'stopped' }
  | { readonly outcome: 'unreachable'; readonly detail: string }
  | {
      readonly outcome: 'failed';
      readonly reason:
        'release_failed' | 'compute_provider_credential_unavailable';
      readonly detail: string;
    };

export interface ProviderReleaseContext {
  readonly executionId: string;
  readonly config: NormalizedDtConfig;
  readonly snapshot: ComputeProviderSnapshot;
  readonly secrets: ResolvedSecrets;
  readonly resources: readonly ProviderResourceRef[];
  readonly firstAttemptAt?: Date;
  readonly signal?: AbortSignal;
}

export type ReleaseResult =
  | {
      readonly outcome: 'released';
      readonly releasedHandles: readonly string[];
    }
  | { readonly outcome: 'unreachable'; readonly detail: string }
  | {
      readonly outcome: 'failed';
      readonly reason:
        'release_failed' | 'compute_provider_credential_unavailable';
      readonly detail: string;
    };

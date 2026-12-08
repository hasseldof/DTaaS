import { Inject, Injectable } from '@nestjs/common';
import {
  isDirectPhysicalTwinConnection,
  type NormalizedDtConfig,
} from '../../dt-configuration/index.js';
import {
  COMPUTE_PROVIDER_ADAPTER_REGISTRY,
  type IComputeProviderAdapterRegistry,
} from '../../provider-adapters/index.js';
import type { ExecutionRecord } from '../executions.types.js';
import type {
  ActionHandlerContext,
  ActionHandlerResult,
  IActionHandler,
} from './action-handler.interface.js';

function collectProvisionBindingKeys(config: NormalizedDtConfig): string[] {
  const keys = ['compute_provider'];
  if (config.infrastructure.imagePullCredentialRef) {
    keys.push('image_registry');
  }
  for (const asset of config.assets) {
    if (asset.mode === 'stage') {
      if (asset.source.type === 'git' && asset.source.credentialRef) {
        keys.push(`staged:${asset.name}`);
      }
    } else if (asset.source.credentialRef) {
      keys.push(`linked:${asset.name}`);
    }
  }
  for (const svc of config.externalServices) {
    if (svc.credentialRef) {
      keys.push(`external_service:${svc.name}`);
    }
  }
  for (const pt of config.physicalTwins) {
    pt.connections?.forEach((conn, connIndex) => {
      if (isDirectPhysicalTwinConnection(conn) && conn.credentialRef) {
        keys.push(`physical_twin:${pt.name}:${connIndex}`);
      }
    });
  }
  return keys;
}

@Injectable()
export default class ProvisionHandler implements IActionHandler {
  readonly kinds = ['provision'] as const;

  constructor(
    @Inject(COMPUTE_PROVIDER_ADAPTER_REGISTRY)
    private readonly adapterRegistry: IComputeProviderAdapterRegistry,
  ) {}

  timeoutSec(execution: ExecutionRecord): number {
    return execution.dtConfig.infrastructure.timeouts.stagingSec;
  }

  bindingKeys(execution: ExecutionRecord): readonly string[] {
    return collectProvisionBindingKeys(execution.dtConfig);
  }

  async execute(
    ctx: ActionHandlerContext,
    signal: AbortSignal,
  ): Promise<ActionHandlerResult> {
    const adapter = this.adapterRegistry.get(ctx.execution.computeProviderKind);
    const res = await adapter.start({
      executionId: ctx.execution.id,
      config: ctx.execution.dtConfig,
      snapshot: ctx.execution.computeProviderSnapshot,
      secrets: ctx.secrets,
      resources: ctx.resources.map((r) => ({
        kind: r.resourceKind,
        platformHandle: r.platformHandle,
      })),
      priorAttemptedMutation: ctx.priorAttemptedMutation,
      firstAttemptAt: ctx.firstAttemptAt,
      signal,
      markAttemptedMutation: () => ctx.fence.markAttemptedMutation(),
      recordResource: (kind, handle) => ctx.fence.recordResource(kind, handle),
    });

    if (res.outcome === 'started') {
      return { status: 'succeeded', resultPhase: res.phase };
    }
    if (res.outcome === 'unreachable') {
      return {
        status: 'unreachable',
        failureReason: 'unreachable',
        failureDetail: res.detail,
      };
    }
    return {
      status: 'failed',
      failureReason: res.reason,
      failureDetail: res.detail,
    };
  }
}

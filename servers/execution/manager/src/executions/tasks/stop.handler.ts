import { Inject, Injectable } from '@nestjs/common';
import { CONFIG_SERVICE, type IConfig } from '../../config/config.interface.js';
import {
  COMPUTE_PROVIDER_ADAPTER_REGISTRY,
  type IComputeProviderAdapterRegistry,
} from '../../provider-adapters/index.js';
import type {
  ActionHandlerContext,
  ActionHandlerResult,
  IActionHandler,
} from './action-handler.interface.js';

@Injectable()
export default class StopHandler implements IActionHandler {
  readonly kinds = ['stop'] as const;

  constructor(
    @Inject(COMPUTE_PROVIDER_ADAPTER_REGISTRY)
    private readonly adapterRegistry: IComputeProviderAdapterRegistry,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
  ) {}

  timeoutSec(): number {
    const cfg = this.config.getExecutions();
    return cfg.dockerDefaultStopTimeoutSec + cfg.observeTimeoutSec;
  }

  bindingKeys(): readonly string[] {
    return ['compute_provider'];
  }

  async execute(
    ctx: ActionHandlerContext,
    signal: AbortSignal,
  ): Promise<ActionHandlerResult> {
    const adapter = this.adapterRegistry.get(ctx.execution.computeProviderKind);
    const res = await adapter.stop({
      executionId: ctx.execution.id,
      config: ctx.execution.dtConfig,
      snapshot: ctx.execution.computeProviderSnapshot,
      secrets: ctx.secrets,
      resources: ctx.resources.map((r) => ({
        kind: r.resourceKind,
        platformHandle: r.platformHandle,
      })),
      priorProvisionSucceeded: ctx.priorProvisionSucceeded,
      firstAttemptAt: ctx.firstAttemptAt,
      stopTimeoutSec: this.config.getExecutions().dockerDefaultStopTimeoutSec,
      signal,
      recordResource: (kind, handle) => ctx.fence.recordResource(kind, handle),
    });

    if (res.outcome === 'stopped') {
      return { status: 'succeeded' };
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

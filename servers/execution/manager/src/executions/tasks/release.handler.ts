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
export default class ReleaseHandler implements IActionHandler {
  readonly kinds = ['release'] as const;

  constructor(
    @Inject(COMPUTE_PROVIDER_ADAPTER_REGISTRY)
    private readonly adapterRegistry: IComputeProviderAdapterRegistry,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
  ) {}

  timeoutSec(): number {
    return this.config.getExecutions().observeTimeoutSec + 15;
  }

  bindingKeys(): readonly string[] {
    return ['compute_provider'];
  }

  async execute(
    ctx: ActionHandlerContext,
    signal: AbortSignal,
  ): Promise<ActionHandlerResult> {
    const unreleased = ctx.resources.filter(
      (r) => r.releasedAt === null && r.abandonedAt === null,
    );
    const unreleasedIds = unreleased.map((r) => r.id);
    await ctx.fence.markReleaseRequested(unreleasedIds);

    const adapter = this.adapterRegistry.get(ctx.execution.computeProviderKind);
    const res = await adapter.release({
      executionId: ctx.execution.id,
      config: ctx.execution.dtConfig,
      snapshot: ctx.execution.computeProviderSnapshot,
      secrets: ctx.secrets,
      resources: ctx.resources.map((r) => ({
        kind: r.resourceKind,
        platformHandle: r.platformHandle,
      })),
      firstAttemptAt: ctx.firstAttemptAt,
      signal,
    });

    if (res.outcome === 'released') {
      return { status: 'succeeded', releasedResourceIds: unreleasedIds };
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

import { Inject, Injectable } from '@nestjs/common';
import {
  COMPUTE_PROVIDER_ADAPTER_REGISTRY,
  type IComputeProviderAdapterRegistry,
} from '../../provider-adapters/index.js';
import type { ExecutionRecord } from '../executions.types.js';
import type { ClaimedAction } from '../interfaces/execution-repository.interface.js';
import type {
  ActionHandlerContext,
  ActionHandlerResult,
  IActionHandler,
} from './action-handler.interface.js';

@Injectable()
export default class LifecycleScriptHandler implements IActionHandler {
  readonly kinds = ['save', 'terminate'] as const;

  constructor(
    @Inject(COMPUTE_PROVIDER_ADAPTER_REGISTRY)
    private readonly adapterRegistry: IComputeProviderAdapterRegistry,
  ) {}

  timeoutSec(execution: ExecutionRecord, kind: 'save' | 'terminate'): number {
    return kind === 'terminate'
      ? execution.dtConfig.infrastructure.timeouts.terminateSec
      : execution.dtConfig.infrastructure.timeouts.saveSec;
  }

  validate(claim: ClaimedAction): ActionHandlerResult | null {
    const phase = claim.action.kind === 'terminate' ? 'terminate' : 'save';
    const command =
      phase === 'save'
        ? claim.execution.dtConfig.manifest.lifecycle.save
        : claim.execution.dtConfig.manifest.lifecycle.terminate;

    if (!command || command.length === 0) {
      return {
        status: 'failed',
        failureReason: 'script_not_defined',
        failureDetail: `No "${phase}" command defined in DT configuration`,
      };
    }

    const adapter = this.adapterRegistry.get(
      claim.execution.computeProviderKind,
    );
    if (!adapter.runScript) {
      return {
        status: 'failed',
        failureReason: 'unsupported_operation',
        failureDetail: `Provider "${adapter.kind}" does not support lifecycle scripts`,
      };
    }

    return null;
  }

  bindingKeys(): readonly string[] {
    return ['compute_provider'];
  }

  async execute(
    ctx: ActionHandlerContext,
    signal: AbortSignal,
  ): Promise<ActionHandlerResult> {
    const phase = ctx.action.kind === 'terminate' ? 'terminate' : 'save';
    const command =
      phase === 'save'
        ? ctx.execution.dtConfig.manifest.lifecycle.save!
        : ctx.execution.dtConfig.manifest.lifecycle.terminate!;
    const adapter = this.adapterRegistry.get(ctx.execution.computeProviderKind);

    const res = await adapter.runScript!({
      executionId: ctx.execution.id,
      phase,
      command,
      config: ctx.execution.dtConfig,
      snapshot: ctx.execution.computeProviderSnapshot,
      secrets: ctx.secrets,
      resources: ctx.resources.map((r) => ({
        kind: r.resourceKind,
        platformHandle: r.platformHandle,
      })),
      signal,
      recordScriptHandle: (handle) => ctx.fence.recordScriptHandle(handle),
    });

    if (res.outcome === 'completed') {
      const output = res.output
        ? { source: phase, content: res.output }
        : undefined;
      if (res.exitCode === 0) {
        return { status: 'succeeded', exitCode: 0, output };
      }
      return {
        status: 'failed',
        exitCode: res.exitCode,
        failureReason: 'script_failed',
        failureDetail: `${phase} lifecycle script exited with code ${res.exitCode}`,
        output,
      };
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

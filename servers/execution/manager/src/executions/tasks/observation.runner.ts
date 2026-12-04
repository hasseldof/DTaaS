import { Inject, Injectable } from '@nestjs/common';
import { describeError } from '../../common/errors/app.error.js';
import { CONFIG_SERVICE, type IConfig } from '../../config/config.interface.js';
import {
  COMPUTE_PROVIDER_ADAPTER_REGISTRY,
  type IComputeProviderAdapterRegistry,
} from '../../provider-adapters/index.js';
import { EXECUTION_FACT_RECORDER } from '../executions.tokens.js';
import type { IExecutionFactRecorder } from '../interfaces/execution-repository.interface.js';
import ExecutionSecretResolver from './execution-secret.resolver.js';

@Injectable()
export default class ObservationRunner {
  constructor(
    @Inject(COMPUTE_PROVIDER_ADAPTER_REGISTRY)
    private readonly adapterRegistry: IComputeProviderAdapterRegistry,
    private readonly secretResolver: ExecutionSecretResolver,
    @Inject(EXECUTION_FACT_RECORDER)
    private readonly factRecorder: IExecutionFactRecorder,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
  ) {}

  async run(executionId: string, jobSignal: AbortSignal): Promise<void> {
    const ctx = await this.factRecorder.getObservationContext(executionId);
    if (!ctx) return;

    const { startTs, snapshot } = ctx;
    const { execution, resources, observation, unconfirmedScriptHandles } =
      snapshot;

    const secretRes = await this.secretResolver.resolve(executionId, [
      'compute_provider',
    ]);
    if (!secretRes.ok) {
      await this.factRecorder.saveObservation({
        executionId,
        startTs,
        isReachable: false,
        failureReason: secretRes.reason,
        platformDetail: secretRes.detail,
      });
      return;
    }

    const timeoutSec = this.config.getExecutions().observeTimeoutSec;
    const signal = AbortSignal.any([
      jobSignal,
      AbortSignal.timeout(timeoutSec * 1000),
    ]);

    try {
      const adapter = this.adapterRegistry.get(execution.computeProviderKind);
      const result = await adapter.observe({
        executionId,
        config: execution.dtConfig,
        snapshot: execution.computeProviderSnapshot,
        secrets: secretRes.secrets,
        resources: resources.map((r) => ({
          kind: r.resourceKind,
          platformHandle: r.platformHandle,
        })),
        logCursor: observation.logCursor,
        unconfirmedScriptHandles,
        signal,
      });

      if (!result.isReachable) {
        await this.factRecorder.saveObservation({
          executionId,
          startTs,
          isReachable: false,
          failureReason: result.failureReason,
          platformDetail: result.platformDetail,
        });
        return;
      }

      await this.factRecorder.saveObservation({
        executionId,
        startTs,
        isReachable: true,
        observedStatus: result.observedStatus,
        executeStartedAt: result.executeStartedAt ?? null,
        exitCode: result.exitCode ?? null,
        endReason: result.endReason ?? null,
        platformDetail: result.platformDetail ?? null,
        activeLifecycleScriptHandles: result.activeLifecycleScriptHandles,
        logCursor: result.updatedLogCursor,
        outputChunks: result.outputChunks,
      });
    } catch (error: unknown) {
      if (jobSignal.aborted) return;
      await this.factRecorder.saveObservation({
        executionId,
        startTs,
        isReachable: false,
        failureReason: 'unreachable',
        platformDetail: describeError(error),
      });
    }
  }
}

import { Inject, Injectable } from '@nestjs/common';
import { describeError } from '../../common/errors/domain.error.js';
import { CLOCK_TOKEN, type IClock } from '../../common/utils/clock.js';
import { generateUuidV7 } from '../../common/utils/uuidv7.js';
import { CONFIG_SERVICE, type IConfig } from '../../config/config.interface.js';
import {
  COMPUTE_PROVIDER_ADAPTER_REGISTRY,
  type IComputeProviderAdapterRegistry,
} from '../../provider-adapters/index.js';
import { buildReachabilityChangedEvent } from '../domain/execution-events.js';
import {
  EXECUTION_READ_REPOSITORY,
  EXECUTION_UNIT_OF_WORK,
} from '../executions.tokens.js';
import type { IExecutionReadRepository } from '../interfaces/execution-read-repository.interface.js';
import type {
  IExecutionUnitOfWork,
  SaveObservationInput,
} from '../interfaces/execution-unit-of-work.interface.js';
import ExecutionSecretResolver from './execution-secret.resolver.js';

@Injectable()
export default class ExecutionObservationService {
  constructor(
    @Inject(COMPUTE_PROVIDER_ADAPTER_REGISTRY)
    private readonly adapterRegistry: IComputeProviderAdapterRegistry,
    private readonly secretResolver: ExecutionSecretResolver,
    @Inject(EXECUTION_READ_REPOSITORY)
    private readonly readRepo: IExecutionReadRepository,
    @Inject(EXECUTION_UNIT_OF_WORK)
    private readonly uow: IExecutionUnitOfWork,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
    @Inject(CLOCK_TOKEN) private readonly clock: IClock,
  ) {}

  async observe(executionId: string, jobSignal: AbortSignal): Promise<void> {
    const ctx = await this.readRepo.getObservationContext(executionId);
    if (!ctx) return;

    const { startTs, snapshot } = ctx;
    const { execution, resources, observation, unconfirmedScriptHandles } =
      snapshot;

    const secretRes = await this.secretResolver.resolve(executionId, [
      'compute_provider',
    ]);
    if (!secretRes.ok) {
      await this.recordObservation({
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
        await this.recordObservation({
          executionId,
          startTs,
          isReachable: false,
          failureReason: result.failureReason,
          platformDetail: result.platformDetail,
        });
        return;
      }

      await this.recordObservation({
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
      await this.recordObservation({
        executionId,
        startTs,
        isReachable: false,
        failureReason: 'unreachable',
        platformDetail: describeError(error),
      });
    }
  }

  private async recordObservation(input: SaveObservationInput): Promise<void> {
    await this.uow.run(async ({ executions, outbox }) => {
      const saved = await executions.saveObservation(input);
      if (saved.accepted && saved.reachabilityFlippedTo !== undefined) {
        const occurredAt = saved.observation.lastAttemptAt ?? this.clock.now();
        await outbox.enqueueEvent(
          buildReachabilityChangedEvent({
            eventId: generateUuidV7(occurredAt.getTime()),
            execution: saved.execution,
            observation: saved.observation,
            occurredAt,
          }),
        );
      }
    });
  }
}

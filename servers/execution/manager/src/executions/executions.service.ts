import { Inject, Injectable } from '@nestjs/common';
import {
  AUTHORIZATION_POLICY,
  type CallerIdentity,
  HttpAuthzMapper,
  type IAuthorizationPolicy,
} from '../auth/index.js';
import { AppError, type AppErrorCode } from '../common/errors/app.error.js';
import { CLOCK_TOKEN, type IClock } from '../common/utils/clock.js';
import { generateUuidV7 } from '../common/utils/uuidv7.js';
import {
  EXECUTION_GRANT_SERVICE,
  type IExecutionGrantService,
} from '../credentials/index.js';
import {
  ConfigurationValidationError,
  DT_CONFIGURATION_INTERPRETER,
  type IDtConfigurationInterpreter,
  type NormalizedDtConfig,
} from '../dt-configuration/index.js';
import {
  COMPUTE_PROVIDER_REGISTRY,
  type IComputeProviderRegistry,
} from '../provider-registry/index.js';
import { buildStatusChangedEvent } from './domain/execution-events.js';
import { createDefaultObservation } from './domain/execution-lifecycle.js';
import {
  type ExecutionDetailsDto,
  type ExecutionSummaryDto,
  toExecutionDetailsDto,
  toExecutionSummaryDto,
} from './dto/executions.dto.js';
import ExecutionReconciliationService from './execution-reconciliation.service.js';
import {
  EXECUTION_READ_REPOSITORY,
  EXECUTION_UNIT_OF_WORK,
} from './executions.tokens.js';
import type { CommandRejectionReason } from './executions.types.js';
import type {
  IExecutionReadRepository,
  OutputQueryOptions,
} from './interfaces/execution-read-repository.interface.js';
import type { IExecutionUnitOfWork } from './interfaces/execution-unit-of-work.interface.js';

const SAGA_STEP2_DEFERRED_WAKE_MS = 5000;

function mapRejectionToErrorCode(reason: CommandRejectionReason): AppErrorCode {
  switch (reason) {
    case 'invalid_status':
    case 'action_in_progress':
      return 'conflict';
    case 'lifecycle_scripts_unsupported':
      return 'not_implemented';
    case 'save_command_not_configured':
      return 'unprocessable_entity';
  }
}

@Injectable()
export default class ExecutionsService {
  constructor(
    @Inject(EXECUTION_READ_REPOSITORY)
    private readonly readRepo: IExecutionReadRepository,
    @Inject(EXECUTION_UNIT_OF_WORK) private readonly uow: IExecutionUnitOfWork,
    @Inject(DT_CONFIGURATION_INTERPRETER)
    private readonly interpreter: IDtConfigurationInterpreter,
    @Inject(COMPUTE_PROVIDER_REGISTRY)
    private readonly providerRegistry: IComputeProviderRegistry,
    @Inject(EXECUTION_GRANT_SERVICE)
    private readonly executionGrantService: IExecutionGrantService,
    @Inject(AUTHORIZATION_POLICY) private readonly authz: IAuthorizationPolicy,
    private readonly authzMapper: HttpAuthzMapper,
    private readonly reconciliationService: ExecutionReconciliationService,
    @Inject(CLOCK_TOKEN) private readonly clock: IClock,
  ) {}

  async requestStart(
    caller: CallerIdentity,
    rawConfig: string | readonly unknown[],
  ): Promise<ExecutionSummaryDto> {
    let config: NormalizedDtConfig;
    try {
      config = this.interpreter.interpret(rawConfig);
    } catch (error: unknown) {
      if (error instanceof ConfigurationValidationError) {
        throw new AppError('validation_failed', error.message, error.issues);
      }
      throw error;
    }

    const provider = await this.providerRegistry.selectForExecution(caller, {
      mode: config.manifest.mode,
      infrastructure: config.infrastructure,
    });

    const now = this.clock.now();
    const executionId = generateUuidV7(now.getTime());

    // Saga Step 1: Reserve least-privilege grant in credentials TX
    await this.executionGrantService.createGrant(executionId, caller, config, {
      computeProviderId: provider.id,
      ownerType: provider.ownerType,
      ownerId: provider.ownerId,
      credentialMetadataId: provider.credentialMetadataId,
    });

    // Saga Step 2: Persist execution in starting state with FR28 fence
    let inserted = false;
    try {
      await this.uow.run(({ executions }) =>
        executions.createStarting({
          id: executionId,
          dtId: config.manifest.id,
          dtVersion: config.manifest.version,
          ownerType: 'user',
          ownerId: caller.sub,
          dtConfig: config,
          computeProviderId: provider.id,
          computeProviderKind: provider.providerKind,
          computeProviderSnapshot: {
            computeProviderId: provider.id,
            name: provider.name,
            providerKind: provider.providerKind,
            maxJobDurationSec: provider.maxJobDurationSec,
            config: provider.config,
            capabilities: provider.capabilities,
          },
          deferredWakeMs: SAGA_STEP2_DEFERRED_WAKE_MS,
        }),
      );
      inserted = true;

      const stillActive = await this.providerRegistry.isActive(provider.id);
      if (!stillActive) {
        throw new AppError(
          'conflict',
          'Selected compute provider is unavailable or being deleted',
        );
      }

      const activated = await this.uow.run(async ({ executions, outbox }) => {
        const rec = await executions.activateStarting(executionId);
        await outbox.enqueueEvent(
          buildStatusChangedEvent({
            eventId: generateUuidV7(now.getTime()),
            execution: rec,
            previousStatus: null,
            nextStatus: 'starting',
            occurredAt: now,
            outcome: null,
          }),
        );
        return rec;
      });

      await this.reconciliationService.wake(executionId);

      return toExecutionSummaryDto(
        activated,
        [],
        [],
        createDefaultObservation(executionId),
      );
    } catch (error: unknown) {
      if (inserted) {
        await this.uow
          .run(({ executions }) =>
            executions.deleteUnactivatedExecution(executionId),
          )
          .catch(() => {});
      }
      await this.executionGrantService.revokeGrant(executionId).catch(() => {});
      throw error;
    }
  }

  async listExecutions(caller: CallerIdentity): Promise<ExecutionSummaryDto[]> {
    const filter = this.authz.readableExecutionFilter(caller);
    const snapshots = await this.readRepo.list(filter);
    return snapshots.map((s) =>
      toExecutionSummaryDto(
        s.execution,
        s.resources,
        s.actionRuns,
        s.observation,
      ),
    );
  }

  async getExecution(
    caller: CallerIdentity,
    executionId: string,
    outputOpts: OutputQueryOptions = {},
  ): Promise<ExecutionDetailsDto> {
    const meta = await this.readRepo.findMeta(executionId);
    if (!meta) {
      throw new AppError('not_found', 'Execution was not found');
    }
    this.authzMapper.assertAllowed(
      this.authz.canViewExecution(caller, meta),
      'Execution',
    );
    const details = await this.readRepo.findDetails(executionId, outputOpts);
    if (!details) {
      throw new AppError('not_found', 'Execution was not found');
    }
    return toExecutionDetailsDto(
      details.execution,
      details.resources,
      details.actionRuns,
      details.observation,
      details.output,
    );
  }

  async requestSave(
    caller: CallerIdentity,
    executionId: string,
  ): Promise<{ readonly actionId: string; readonly executionId: string }> {
    const meta = await this.readRepo.findMeta(executionId);
    if (!meta) {
      throw new AppError('not_found', 'Execution was not found');
    }
    this.authzMapper.assertAllowed(
      this.authz.canMutateExecution(caller, meta),
      'Execution',
    );
    const reply = await this.reconciliationService.reconcileCommand(
      executionId,
      { kind: 'save' },
    );
    if (!reply.accepted || !('actionId' in reply)) {
      throw new AppError(
        !reply.accepted ? mapRejectionToErrorCode(reply.reason) : 'conflict',
        !reply.accepted
          ? reply.message
          : 'Save operation could not be accepted',
      );
    }
    return { actionId: reply.actionId, executionId };
  }

  async requestTermination(
    caller: CallerIdentity,
    executionId: string,
  ): Promise<ExecutionDetailsDto> {
    const meta = await this.readRepo.findMeta(executionId);
    if (!meta) {
      throw new AppError('not_found', 'Execution was not found');
    }
    this.authzMapper.assertAllowed(
      this.authz.canMutateExecution(caller, meta),
      'Execution',
    );
    const reply = await this.reconciliationService.reconcileCommand(
      executionId,
      { kind: 'terminate' },
    );
    if (!reply.accepted) {
      throw new AppError(mapRejectionToErrorCode(reply.reason), reply.message);
    }
    return this.getExecution(caller, executionId);
  }
}

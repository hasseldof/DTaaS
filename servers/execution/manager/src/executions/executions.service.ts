import { Inject, Injectable } from '@nestjs/common';
import {
  AUTHORIZATION_POLICY,
  type CallerIdentity,
  HttpAuthzMapper,
  type IAuthorizationPolicy,
} from '../auth/index.js';
import { AppError } from '../common/errors/app.error.js';
import { CLOCK_TOKEN, type IClock } from '../common/utils/clock.js';
import { generateUuidV7 } from '../common/utils/uuidv7.js';
import {
  CREDENTIAL_BROKER,
  type ICredentialBroker,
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
import ExecutionReconciler from './execution.reconciler.js';
import { EXECUTION_REPOSITORY } from './executions.tokens.js';
import {
  type ExecutionDetailsDto,
  type ExecutionSummaryDto,
  toExecutionSummaryDto,
} from './executions.types.js';
import type {
  IExecutionRepository,
  OutputQueryOptions,
} from './interfaces/execution-repository.interface.js';

const SAGA_STEP2_DEFERRED_WAKE_MS = 5000;

@Injectable()
export default class ExecutionsService {
  constructor(
    @Inject(EXECUTION_REPOSITORY) private readonly repo: IExecutionRepository,
    @Inject(DT_CONFIGURATION_INTERPRETER)
    private readonly interpreter: IDtConfigurationInterpreter,
    @Inject(COMPUTE_PROVIDER_REGISTRY)
    private readonly providerRegistry: IComputeProviderRegistry,
    @Inject(CREDENTIAL_BROKER)
    private readonly credentialBroker: ICredentialBroker,
    @Inject(AUTHORIZATION_POLICY) private readonly authz: IAuthorizationPolicy,
    private readonly authzMapper: HttpAuthzMapper,
    private readonly reconciler: ExecutionReconciler,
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
    await this.credentialBroker.createGrant(executionId, caller, config, {
      computeProviderId: provider.id,
      ownerType: provider.ownerType,
      ownerId: provider.ownerId,
      credentialMetadataId: provider.credentialMetadataId,
    });

    // Saga Step 2: Persist execution in starting state with FR28 fence
    let inserted = false;
    try {
      await this.repo.withTransaction((tx) =>
        this.repo.insertExecutionStarting(tx, {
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

      const activated = await this.repo.withTransaction((tx) =>
        this.repo.activateStartingExecution(tx, executionId, {
          eventId: generateUuidV7(now.getTime()),
          eventType: 'execution.status_changed',
          executionId,
          ownerId: caller.sub,
          dtId: config.manifest.id,
          status: 'starting',
          previousStatus: null,
          outcome: null,
          occurredAt: now.toISOString(),
        }),
      );

      await this.reconciler.wake(executionId);

      return toExecutionSummaryDto(activated, [], [], {
        executionId,
        observeAt: null,
        lastAttemptAt: null,
        isReachable: true,
        unreachableSince: null,
        failureReason: null,
        lastObservedAt: null,
        observedStatus: null,
        executeStartedAt: null,
        exitCode: null,
        endReason: null,
        platformDetail: null,
        activeLifecycleScriptHandles: [],
        logCursor: null,
      });
    } catch (error: unknown) {
      if (inserted) {
        await this.repo.deleteUnactivatedExecution(executionId).catch(() => {});
      }
      await this.credentialBroker.revokeGrant(executionId).catch(() => {});
      throw error;
    }
  }

  async listExecutions(caller: CallerIdentity): Promise<ExecutionSummaryDto[]> {
    const filter = this.authz.readableExecutionFilter(caller);
    return this.repo.list(filter);
  }

  async getExecution(
    caller: CallerIdentity,
    executionId: string,
    outputOpts: OutputQueryOptions = {},
  ): Promise<ExecutionDetailsDto> {
    const meta = await this.repo.findMeta(executionId);
    if (!meta) {
      throw new AppError('not_found', 'Execution was not found');
    }
    this.authzMapper.assertAllowed(
      this.authz.canViewExecution(caller, meta),
      'Execution',
    );
    const details = await this.repo.findDetails(executionId, outputOpts);
    if (!details) {
      throw new AppError('not_found', 'Execution was not found');
    }
    return details;
  }

  async requestSave(
    caller: CallerIdentity,
    executionId: string,
  ): Promise<{ readonly actionId: string; readonly executionId: string }> {
    const meta = await this.repo.findMeta(executionId);
    if (!meta) {
      throw new AppError('not_found', 'Execution was not found');
    }
    this.authzMapper.assertAllowed(
      this.authz.canMutateExecution(caller, meta),
      'Execution',
    );
    const reply = await this.reconciler.reconcile(executionId, {
      kind: 'save',
    });
    if (!reply || !reply.accepted || !('actionId' in reply)) {
      throw new AppError(
        reply && !reply.accepted ? reply.errorCode : 'conflict',
        reply && !reply.accepted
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
    const meta = await this.repo.findMeta(executionId);
    if (!meta) {
      throw new AppError('not_found', 'Execution was not found');
    }
    this.authzMapper.assertAllowed(
      this.authz.canMutateExecution(caller, meta),
      'Execution',
    );
    const reply = await this.reconciler.reconcile(executionId, {
      kind: 'terminate',
    });
    if (!reply || !reply.accepted) {
      throw new AppError(
        reply && !reply.accepted ? reply.errorCode : 'conflict',
        reply && !reply.accepted
          ? reply.message
          : 'Termination could not be accepted',
      );
    }
    return this.getExecution(caller, executionId);
  }
}

import { Inject, Injectable } from '@nestjs/common';
import { CLOCK_TOKEN, type IClock } from '../common/utils/clock.js';
import { generateUuidV7 } from '../common/utils/uuidv7.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import {
  type IProviderCapabilitiesLookup,
  PROVIDER_CAPABILITIES_LOOKUP,
} from '../provider-adapters/index.js';
import {
  buildSaveUpdatedEventIfApplicable,
  buildStatusChangedEvent,
} from './domain/execution-events.js';
import { reconcileExecution } from './domain/execution-reconciliation.js';
import { resolveActionTimeoutSec } from './domain/execution-timeouts.js';
import { ExecutionNotFoundError } from './executions.errors.js';
import {
  EXECUTION_READ_REPOSITORY,
  EXECUTION_UNIT_OF_WORK,
} from './executions.tokens.js';
import type {
  CommandReply,
  ExecutionCommand,
  ExecutionReconciliationConfig,
  ExecutionView,
  ReconciliationCommandResult,
  ReconciliationPlan,
  ScheduledActionSpec,
} from './executions.types.js';
import type { IExecutionReadRepository } from './interfaces/execution-read-repository.interface.js';
import type {
  IExecutionTransaction,
  IExecutionUnitOfWork,
} from './interfaces/execution-unit-of-work.interface.js';

const RETRY_BACKOFF_SEC = [2, 5, 15, 30];
const MAX_PROVISION_ATTEMPTS = 5;
const SWEEP_BATCH_LIMIT = 50;

function hasStateChanges(plan: ReconciliationPlan): boolean {
  return (
    plan.status !== undefined ||
    plan.nextActionKind !== undefined ||
    plan.abortActionIds.length > 0 ||
    plan.cancelActionIds.length > 0 ||
    plan.interruptActionIds.length > 0 ||
    plan.markAbortRequestedActionIds.length > 0 ||
    plan.abandonRelease ||
    plan.enqueueGrantRevoke ||
    plan.statusTransitions.length > 0 ||
    plan.observeAt !== undefined
  );
}

function toCommandReply(
  result: ReconciliationCommandResult | undefined,
  scheduledActionId: string | undefined,
): CommandReply | undefined {
  if (!result) return undefined;
  if (!result.accepted) return result;
  if (result.kind === 'terminate') {
    return { accepted: true, status: result.status };
  }
  return { accepted: true, actionId: scheduledActionId! };
}

@Injectable()
export default class ExecutionReconciliationService {
  constructor(
    @Inject(EXECUTION_READ_REPOSITORY)
    private readonly readRepo: IExecutionReadRepository,
    @Inject(EXECUTION_UNIT_OF_WORK)
    private readonly uow: IExecutionUnitOfWork,
    @Inject(PROVIDER_CAPABILITIES_LOOKUP)
    private readonly capabilitiesLookup: IProviderCapabilitiesLookup,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
    @Inject(CLOCK_TOKEN) private readonly clock: IClock,
  ) {}

  async reconcileCommand(
    executionId: string,
    command: ExecutionCommand,
  ): Promise<CommandReply> {
    return this.uow.run(async (tx) => {
      const view = await tx.executions.loadForCommand(executionId);
      if (!view) {
        throw new ExecutionNotFoundError();
      }
      const reply = await this.applyReconciliation(tx, view, command);
      return reply!;
    });
  }

  async reconcileBackground(executionId: string): Promise<void> {
    await this.uow.run(async (tx) => {
      const view = await tx.executions.tryLoadForReconciliation(executionId);
      if (!view) return;
      await this.applyReconciliation(tx, view);
    });
  }

  async wake(executionId: string): Promise<void> {
    try {
      await this.reconcileBackground(executionId);
    } catch {
      await this.uow
        .run(({ executions }) => executions.markDue(executionId))
        .catch(() => {});
    }
  }

  async sweepDue(): Promise<void> {
    const dueIds = await this.readRepo.listDue(SWEEP_BATCH_LIMIT);
    for (const id of dueIds) {
      await this.reconcileBackground(id);
    }

    await this.uow.run(async ({ executions, outbox }) => {
      const claimed = await executions.claimDueObservations(SWEEP_BATCH_LIMIT);
      for (const item of claimed) {
        await outbox.enqueueObservation({
          executionId: item.executionId,
          computeProviderId: item.computeProviderId,
        });
      }
    });
  }

  private async applyReconciliation(
    tx: IExecutionTransaction,
    view: ExecutionView,
    command?: ExecutionCommand,
  ): Promise<CommandReply | undefined> {
    const { executions, outbox } = tx;
    const executionId = view.execution.id;
    const plan = reconcileExecution(
      view,
      this.buildReconciliationConfig(view),
      command,
    );

    if (
      plan.commandResult &&
      !plan.commandResult.accepted &&
      !hasStateChanges(plan)
    ) {
      return plan.commandResult;
    }

    // Cancel pending/running jobs BEFORE enqueuing replacement actions so
    // pg-boss singletonKey slots are released within the same transaction.
    for (const actionId of plan.cancelActionIds) {
      await outbox.cancelAction(actionId);
    }

    let scheduledAction: ScheduledActionSpec | null = null;
    if (plan.nextActionKind) {
      const actionId = generateUuidV7(this.clock.now().getTime());
      scheduledAction = {
        id: actionId,
        kind: plan.nextActionKind,
        createdAt: view.now,
      };
      await outbox.enqueueAction({
        actionId,
        executionId,
        kind: plan.nextActionKind,
        computeProviderId: view.execution.computeProviderId,
        timeoutSec: resolveActionTimeoutSec(
          view.execution,
          plan.nextActionKind,
          this.config.getExecutions(),
        ),
      });
    }

    const applied = await executions.applyDecision(view, plan, scheduledAction);

    const effectiveStatus = plan.status ?? view.execution.status;
    for (const saveAction of applied.updatedSaveActions) {
      const occurredAt =
        saveAction.finishedAt ?? saveAction.startedAt ?? this.clock.now();
      const saveEvent = buildSaveUpdatedEventIfApplicable({
        eventId: generateUuidV7(occurredAt.getTime()),
        execution: view.execution,
        effectiveStatus,
        action: saveAction,
        occurredAt,
      });
      if (saveEvent) {
        await outbox.enqueueEvent(saveEvent);
      }
    }

    for (const transition of plan.statusTransitions) {
      await outbox.enqueueEvent(
        buildStatusChangedEvent({
          eventId: generateUuidV7(transition.at.getTime()),
          execution: view.execution,
          previousStatus: transition.from,
          nextStatus: transition.to,
          occurredAt: transition.at,
          outcome: transition.outcome,
        }),
      );
    }

    if (plan.enqueueGrantRevoke) {
      await outbox.enqueueGrantRevoke(executionId);
    }

    return toCommandReply(plan.commandResult, scheduledAction?.id);
  }

  private buildReconciliationConfig(
    view: ExecutionView,
  ): ExecutionReconciliationConfig {
    const execCfg = this.config.getExecutions();
    const capabilities = this.capabilitiesLookup.getCapabilities(
      view.execution.computeProviderKind,
    );
    return {
      startDeadlineSec: execCfg.startDeadlineSec,
      observeIntervalSec: execCfg.observeIntervalSec,
      abortGraceSec: execCfg.abortGraceSec,
      maxProvisionAttempts: MAX_PROVISION_ATTEMPTS,
      retryBackoffSec: RETRY_BACKOFF_SEC,
      supportsLifecycleScripts: capabilities.supportsLifecycleScripts,
    };
  }
}

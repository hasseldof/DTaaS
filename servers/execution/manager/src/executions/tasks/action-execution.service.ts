import { Inject, Injectable } from '@nestjs/common';
import { describeError } from '../../common/errors/domain.error.js';
import { CLOCK_TOKEN, type IClock } from '../../common/utils/clock.js';
import { generateUuidV7 } from '../../common/utils/uuidv7.js';
import { CONFIG_SERVICE, type IConfig } from '../../config/config.interface.js';
import { buildSaveUpdatedEventIfApplicable } from '../domain/execution-events.js';
import { resolveActionTimeoutSec } from '../domain/execution-timeouts.js';
import { UnsupportedActionKindError } from '../executions.errors.js';
import {
  EXECUTION_ACTION_HANDLERS,
  EXECUTION_UNIT_OF_WORK,
} from '../executions.tokens.js';
import type { ExecutionActionKind } from '../executions.types.js';
import type {
  FinishActionInput,
  IExecutionAggregateTx,
  IExecutionUnitOfWork,
} from '../interfaces/execution-unit-of-work.interface.js';
import type {
  ActionJobPayload,
  IExecutionOutbox,
} from '../interfaces/job-queue.interface.js';
import type {
  ActionFence,
  IActionHandler,
} from './action-handler.interface.js';
import ExecutionSecretResolver from './execution-secret.resolver.js';

@Injectable()
export default class ActionExecutionService {
  private readonly handlers: ReadonlyMap<ExecutionActionKind, IActionHandler>;

  constructor(
    @Inject(EXECUTION_UNIT_OF_WORK)
    private readonly uow: IExecutionUnitOfWork,
    private readonly secretResolver: ExecutionSecretResolver,
    @Inject(EXECUTION_ACTION_HANDLERS)
    actionHandlers: readonly IActionHandler[],
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
    @Inject(CLOCK_TOKEN) private readonly clock: IClock,
  ) {
    const map = new Map<ExecutionActionKind, IActionHandler>();
    for (const handler of actionHandlers) {
      for (const kind of handler.kinds) {
        map.set(kind, handler);
      }
    }
    this.handlers = map;
  }

  async execute(
    payload: ActionJobPayload,
    jobSignal: AbortSignal,
  ): Promise<void> {
    const claim = await this.uow.run(async ({ executions, outbox }) => {
      const started = await executions.startAction(payload.actionId);
      if (started.claimed) {
        const occurredAt = started.action.startedAt ?? this.clock.now();
        const saveEvent = buildSaveUpdatedEventIfApplicable({
          eventId: generateUuidV7(occurredAt.getTime()),
          execution: started.execution,
          effectiveStatus: started.execution.status,
          action: started.action,
          occurredAt,
        });
        if (saveEvent) {
          await outbox.enqueueEvent(saveEvent);
        }
      }
      return started;
    });
    if (!claim.claimed) return;

    const handler = this.handlers.get(payload.kind);
    if (!handler) {
      throw new UnsupportedActionKindError(payload.kind);
    }

    const validationFailure = handler.validate?.(claim) ?? null;
    if (validationFailure) {
      await this.recordFinishedAction({
        actionId: payload.actionId,
        ...validationFailure,
      });
      return;
    }

    const timeoutSec = resolveActionTimeoutSec(
      claim.execution,
      payload.kind,
      this.config.getExecutions(),
    );
    const deadlineController = new AbortController();
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      deadlineController.abort();
    }, timeoutSec * 1000);
    timer.unref();

    const combinedSignal = AbortSignal.any([
      jobSignal,
      deadlineController.signal,
    ]);

    try {
      const secretRes = await this.secretResolver.resolve(
        claim.execution.id,
        handler.bindingKeys(claim.execution),
      );
      if (!secretRes.ok) {
        await this.recordFinishedAction({
          actionId: payload.actionId,
          status: secretRes.status,
          failureReason: secretRes.reason,
          failureDetail: secretRes.detail,
        });
        return;
      }

      const fence: ActionFence = {
        markAttemptedMutation: () =>
          this.uow.run(({ executions }) =>
            executions.markAttemptedMutation(claim.action.id),
          ),
        recordResource: (kind, handle) =>
          this.uow.run(({ executions }) =>
            executions.recordResource(
              claim.action.id,
              claim.execution.id,
              kind,
              handle,
            ),
          ),
        recordScriptHandle: (handle) =>
          this.uow.run(({ executions }) =>
            executions.recordScriptHandle(claim.action.id, handle),
          ),
        markReleaseRequested: (resourceIds) =>
          this.uow.run(({ executions }) =>
            executions.markReleaseRequested(claim.action.id, resourceIds),
          ),
      };

      const outcome = await handler.execute(
        {
          execution: claim.execution,
          action: claim.action,
          resources: claim.resources,
          priorAttemptedMutation: claim.priorAttemptedMutation,
          firstAttemptAt: claim.firstAttemptAt,
          priorProvisionSucceeded: claim.priorProvisionSucceeded,
          secrets: secretRes.secrets,
          fence,
        },
        combinedSignal,
      );

      if (timedOut) {
        await this.finishTimedOut(payload, timeoutSec);
        return;
      }
      if (jobSignal.aborted) {
        await this.finishJobAborted(payload);
        return;
      }

      await this.recordFinishedAction({
        actionId: payload.actionId,
        status: outcome.status,
        resultPhase: outcome.resultPhase,
        exitCode: outcome.exitCode,
        failureReason: outcome.failureReason,
        failureDetail: outcome.failureDetail,
        output: outcome.output,
        releasedResourceIds: outcome.releasedResourceIds,
      });
    } catch (error: unknown) {
      if (timedOut) {
        await this.finishTimedOut(payload, timeoutSec);
      } else if (jobSignal.aborted) {
        await this.finishJobAborted(payload);
      } else {
        await this.recordFinishedAction({
          actionId: payload.actionId,
          status: 'failed',
          failureReason: 'platform_error',
          failureDetail: describeError(error),
        });
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async interruptAction(actionId: string): Promise<void> {
    await this.uow.run(async ({ executions, outbox }) => {
      const interrupted = await executions.interruptAction(actionId);
      if (interrupted) {
        await this.enqueueSaveUpdatedIfApplicable(
          outbox,
          interrupted.execution,
          interrupted.action,
        );
      }
    });
  }

  private async recordFinishedAction(input: FinishActionInput): Promise<void> {
    await this.uow.run(async ({ executions, outbox }) => {
      await this.finishActionInTx(executions, outbox, input);
    });
  }

  private async finishActionInTx(
    executions: IExecutionAggregateTx,
    outbox: IExecutionOutbox,
    input: FinishActionInput,
  ): Promise<void> {
    const finished = await executions.finishAction(input);
    if (finished) {
      await this.enqueueSaveUpdatedIfApplicable(
        outbox,
        finished.execution,
        finished.action,
      );
    }
  }

  private async enqueueSaveUpdatedIfApplicable(
    outbox: IExecutionOutbox,
    execution: Parameters<
      typeof buildSaveUpdatedEventIfApplicable
    >[0]['execution'] & {
      readonly status: Parameters<
        typeof buildSaveUpdatedEventIfApplicable
      >[0]['effectiveStatus'];
    },
    action: Parameters<typeof buildSaveUpdatedEventIfApplicable>[0]['action'],
  ): Promise<void> {
    const occurredAt =
      action.finishedAt ?? action.startedAt ?? this.clock.now();
    const saveEvent = buildSaveUpdatedEventIfApplicable({
      eventId: generateUuidV7(occurredAt.getTime()),
      execution,
      effectiveStatus: execution.status,
      action,
      occurredAt,
    });
    if (saveEvent) {
      await outbox.enqueueEvent(saveEvent);
    }
  }

  private async finishTimedOut(
    payload: ActionJobPayload,
    timeoutSec: number,
  ): Promise<void> {
    await this.recordFinishedAction({
      actionId: payload.actionId,
      status: 'timed_out',
      failureReason: 'timed_out',
      failureDetail: `Action "${payload.kind}" exceeded ${timeoutSec}s deadline`,
    });
  }

  private async finishJobAborted(payload: ActionJobPayload): Promise<void> {
    await this.uow.run(async ({ executions, outbox }) => {
      const abortRequested = await executions.isAbortRequested(
        payload.actionId,
      );
      await this.finishActionInTx(executions, outbox, {
        actionId: payload.actionId,
        status: abortRequested ? 'aborted' : 'interrupted',
        failureReason: abortRequested ? 'aborted' : 'interrupted',
        failureDetail: abortRequested
          ? `Action "${payload.kind}" aborted on execution termination`
          : `Action "${payload.kind}" interrupted by worker signal`,
      });
    });
  }
}

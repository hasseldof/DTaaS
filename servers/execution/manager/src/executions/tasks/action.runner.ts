import { Inject, Injectable } from '@nestjs/common';
import { AppError, describeError } from '../../common/errors/app.error.js';
import { EXECUTION_FACT_RECORDER } from '../executions.tokens.js';
import type { ExecutionActionKind } from '../executions.types.js';
import type { IExecutionFactRecorder } from '../interfaces/execution-repository.interface.js';
import type { ActionJobPayload } from '../interfaces/job-queue.interface.js';
import type {
  ActionFence,
  IActionHandler,
} from './action-handler.interface.js';
import ExecutionSecretResolver from './execution-secret.resolver.js';
import LifecycleScriptHandler from './lifecycle-script.handler.js';
import ProvisionHandler from './provision.handler.js';
import ReleaseHandler from './release.handler.js';
import StopHandler from './stop.handler.js';

@Injectable()
export default class ActionRunner {
  private readonly handlers: ReadonlyMap<ExecutionActionKind, IActionHandler>;

  constructor(
    @Inject(EXECUTION_FACT_RECORDER)
    private readonly factRecorder: IExecutionFactRecorder,
    private readonly secretResolver: ExecutionSecretResolver,
    provisionHandler: ProvisionHandler,
    lifecycleScriptHandler: LifecycleScriptHandler,
    stopHandler: StopHandler,
    releaseHandler: ReleaseHandler,
  ) {
    const map = new Map<ExecutionActionKind, IActionHandler>();
    for (const handler of [
      provisionHandler,
      lifecycleScriptHandler,
      stopHandler,
      releaseHandler,
    ]) {
      for (const kind of handler.kinds) {
        map.set(kind, handler);
      }
    }
    this.handlers = map;
  }

  async run(payload: ActionJobPayload, jobSignal: AbortSignal): Promise<void> {
    const claim = await this.factRecorder.startAction(payload.actionId);
    if (!claim.claimed) return;

    const handler = this.handlers.get(payload.kind);
    if (!handler) {
      throw new AppError(
        'internal_error',
        `Unsupported action kind "${payload.kind}"`,
      );
    }

    const validationFailure = handler.validate?.(claim) ?? null;
    if (validationFailure) {
      await this.factRecorder.finishAction({
        actionId: payload.actionId,
        ...validationFailure,
      });
      return;
    }

    const timeoutSec = handler.timeoutSec(claim.execution, payload.kind);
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
        await this.factRecorder.finishAction({
          actionId: payload.actionId,
          status: secretRes.status,
          failureReason: secretRes.reason,
          failureDetail: secretRes.detail,
        });
        return;
      }

      const fence: ActionFence = {
        markAttemptedMutation: () =>
          this.factRecorder.markAttemptedMutation(claim.action.id),
        recordResource: (kind, handle) =>
          this.factRecorder.recordResource(
            claim.action.id,
            claim.execution.id,
            kind,
            handle,
          ),
        recordScriptHandle: (handle) =>
          this.factRecorder.recordScriptHandle(claim.action.id, handle),
        markReleaseRequested: (resourceIds) =>
          this.factRecorder.markReleaseRequested(claim.action.id, resourceIds),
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

      await this.factRecorder.finishAction({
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
        await this.factRecorder.finishAction({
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

  private async finishTimedOut(
    payload: ActionJobPayload,
    timeoutSec: number,
  ): Promise<void> {
    await this.factRecorder.finishAction({
      actionId: payload.actionId,
      status: 'timed_out',
      failureReason: 'timed_out',
      failureDetail: `Action "${payload.kind}" exceeded ${timeoutSec}s deadline`,
    });
  }

  private async finishJobAborted(payload: ActionJobPayload): Promise<void> {
    const abortRequested = await this.factRecorder.isAbortRequested(
      payload.actionId,
    );
    await this.factRecorder.finishAction({
      actionId: payload.actionId,
      status: abortRequested ? 'aborted' : 'interrupted',
      failureReason: abortRequested ? 'aborted' : 'interrupted',
      failureDetail: abortRequested
        ? `Action "${payload.kind}" aborted on execution termination`
        : `Action "${payload.kind}" interrupted by worker signal`,
    });
  }
}

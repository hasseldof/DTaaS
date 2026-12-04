import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../common/errors/app.error.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import {
  COMPUTE_PROVIDER_ADAPTER_REGISTRY,
  type IComputeProviderAdapterRegistry,
} from '../provider-adapters/index.js';
import { decide } from './execution.policy.js';
import {
  EXECUTION_JOB_QUEUE,
  EXECUTION_REPOSITORY,
} from './executions.tokens.js';
import type {
  CommandReply,
  ExecutionActionKind,
  ExecutionCommand,
  ExecutionPolicyConfig,
  ExecutionView,
} from './executions.types.js';
import type { IExecutionRepository } from './interfaces/execution-repository.interface.js';
import type { IJobQueue } from './interfaces/job-queue.interface.js';

const RETRY_BACKOFF_SEC = [2, 5, 15, 30];
const MAX_PROVISION_ATTEMPTS = 5;

@Injectable()
export default class ExecutionReconciler {
  constructor(
    @Inject(EXECUTION_REPOSITORY) private readonly repo: IExecutionRepository,
    @Inject(EXECUTION_JOB_QUEUE) private readonly jobQueue: IJobQueue,
    @Inject(COMPUTE_PROVIDER_ADAPTER_REGISTRY)
    private readonly adapterRegistry: IComputeProviderAdapterRegistry,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
  ) {}

  async reconcile(
    executionId: string,
    command?: ExecutionCommand,
  ): Promise<CommandReply | undefined> {
    return this.runPass(executionId, 'for_update', command);
  }

  async wake(executionId: string): Promise<void> {
    try {
      await this.runPass(executionId, 'skip_locked');
    } catch {
      await this.repo.markDue(executionId).catch(() => {});
    }
  }

  async reconcileIfDue(executionId: string): Promise<void> {
    await this.runPass(executionId, 'skip_locked');
  }

  private async runPass(
    executionId: string,
    lockMode: 'for_update' | 'skip_locked',
    command?: ExecutionCommand,
  ): Promise<CommandReply | undefined> {
    const cancelTargets: Array<{ actionId: string; jobId: string }> = [];
    let reply: CommandReply | undefined;

    await this.repo.withTransaction(async (tx) => {
      const view = await this.repo.lockView(tx, executionId, lockMode);
      if (!view) {
        if (lockMode === 'for_update') {
          throw new AppError('not_found', 'Execution was not found');
        }
        return;
      }

      const policyConfig = this.buildPolicyConfig(view);
      const decision = decide(view, policyConfig, command);
      reply = decision.reply;

      const hasStateChanges =
        decision.status !== undefined ||
        decision.newAction !== undefined ||
        decision.abortActionIds.length > 0 ||
        decision.interruptActionIds.length > 0 ||
        decision.markAbortRequestedActionIds.length > 0 ||
        decision.abandonRelease ||
        decision.enqueueGrantRevoke ||
        decision.events.length > 0 ||
        decision.observeAt !== undefined;

      if (decision.reply && !decision.reply.accepted && !hasStateChanges) {
        return;
      }

      await this.repo.applyDecision(
        tx,
        view,
        decision,
        async (actionId, kind) =>
          this.jobQueue.enqueueAction(
            tx,
            { actionId, executionId, kind },
            view.execution.computeProviderId,
            this.computeActionExpirySec(view, kind),
          ),
      );

      for (const jobId of decision.cancelJobIds) {
        const matched = view.actionRuns.find((a) => a.jobId === jobId);
        if (matched) {
          cancelTargets.push({ actionId: matched.id, jobId });
        }
      }
    });

    for (const target of cancelTargets) {
      await this.jobQueue.cancelAction(target.jobId).catch(() => {});
      await this.repo.markCancelledAt(target.actionId).catch(() => {});
    }

    return reply;
  }

  private buildPolicyConfig(view: ExecutionView): ExecutionPolicyConfig {
    const execCfg = this.config.getExecutions();
    const adapter = this.adapterRegistry.get(
      view.execution.computeProviderKind,
    );
    return {
      startDeadlineSec: execCfg.startDeadlineSec,
      observeIntervalSec: execCfg.observeIntervalSec,
      abortGraceSec: execCfg.abortGraceSec,
      maxProvisionAttempts: MAX_PROVISION_ATTEMPTS,
      retryBackoffSec: RETRY_BACKOFF_SEC,
      supportsLifecycleScripts: adapter.capabilities.supportsLifecycleScripts,
    };
  }

  private computeActionExpirySec(
    view: ExecutionView,
    kind: ExecutionActionKind,
  ): number {
    const timeouts = view.execution.dtConfig.compute.timeouts;
    const execCfg = this.config.getExecutions();
    const margin = 30;
    switch (kind) {
      case 'provision':
        return timeouts.stagingTimeoutSec + margin;
      case 'save':
        return timeouts.saveTimeoutSec + margin;
      case 'terminate':
        return timeouts.terminateTimeoutSec + margin;
      case 'stop':
        return (
          execCfg.dockerDefaultStopTimeoutSec +
          execCfg.observeTimeoutSec +
          margin
        );
      case 'release':
        return execCfg.observeTimeoutSec + margin;
    }
  }
}

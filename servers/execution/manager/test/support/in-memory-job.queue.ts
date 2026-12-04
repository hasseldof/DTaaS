import type {
  ActionJobPayload,
  ExecutionJobHandlers,
  GrantRevokeJobPayload,
  IExecutionTx,
  IJobQueue,
  ObserveJobPayload,
} from '../../src/executions/index.js';
import type { ExecutionDomainEvent } from '../../src/mqtt/index.js';

export default class InMemoryJobQueue implements IJobQueue {
  private seq = 1;
  readonly actions: Array<{ jobId: string; payload: ActionJobPayload }> = [];
  readonly observations: ObserveJobPayload[] = [];
  readonly events: ExecutionDomainEvent[] = [];
  readonly grantRevokes: GrantRevokeJobPayload[] = [];
  readonly cancelledJobIds = new Set<string>();
  private actionAbortControllers = new Map<string, AbortController>();
  private handlers?: ExecutionJobHandlers;

  async enqueueAction(
    _tx: IExecutionTx,
    payload: ActionJobPayload,
    _providerId: string,
  ): Promise<string> {
    const jobId = `job-act-${this.seq++}`;
    this.actions.push({ jobId, payload });
    this.actionAbortControllers.set(jobId, new AbortController());
    return jobId;
  }

  async enqueueObservation(
    _tx: IExecutionTx | null,
    executionId: string,
    _providerId: string,
  ): Promise<string> {
    const jobId = `job-obs-${this.seq++}`;
    this.observations.push({ executionId });
    return jobId;
  }

  async enqueueEvent(
    _tx: IExecutionTx,
    event: ExecutionDomainEvent,
  ): Promise<string> {
    this.events.push(event);
    return `job-evt-${this.seq++}`;
  }

  async enqueueGrantRevoke(
    _tx: IExecutionTx,
    executionId: string,
  ): Promise<string> {
    if (!this.grantRevokes.some((g) => g.executionId === executionId)) {
      this.grantRevokes.push({ executionId });
    }
    return `job-rev-${this.seq++}`;
  }

  async cancelAction(jobId: string): Promise<void> {
    this.cancelledJobIds.add(jobId);
    this.actionAbortControllers.get(jobId)?.abort(new Error('Cancelled'));
  }

  async registerWorkers(handlers: ExecutionJobHandlers): Promise<void> {
    this.handlers = handlers;
  }

  async drainAll(): Promise<void> {
    if (!this.handlers) return;
    while (
      this.actions.length > 0 ||
      this.observations.length > 0 ||
      this.events.length > 0 ||
      this.grantRevokes.length > 0
    ) {
      const nextAct = this.actions.shift();
      if (nextAct) {
        if (this.cancelledJobIds.has(nextAct.jobId)) {
          continue;
        }
        const ctrl =
          this.actionAbortControllers.get(nextAct.jobId) ??
          new AbortController();
        await this.handlers.onAction(nextAct.payload, ctrl.signal);
        continue;
      }
      const nextObs = this.observations.shift();
      if (nextObs) {
        await this.handlers.onObservation(
          nextObs,
          new AbortController().signal,
        );
        continue;
      }
      const nextEvt = this.events.shift();
      if (nextEvt) {
        await this.handlers.onEvent(nextEvt);
        continue;
      }
      const nextRev = this.grantRevokes.shift();
      if (nextRev) {
        await this.handlers.onGrantRevoke(nextRev);
      }
    }
  }
}

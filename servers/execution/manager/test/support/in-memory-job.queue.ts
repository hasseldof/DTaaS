import type {
  ActionJobPayload,
  ExecutionActionRequest,
  ExecutionDomainEvent,
  ExecutionJobHandlers,
  ExecutionObservationRequest,
  GrantRevokeJobPayload,
  IExecutionOutbox,
  IJobQueue,
  ObserveJobPayload,
} from '../../src/executions/index.js';

interface QueueSnapshot {
  readonly actions: ActionJobPayload[];
  readonly observations: ObserveJobPayload[];
  readonly events: ExecutionDomainEvent[];
  readonly grantRevokes: GrantRevokeJobPayload[];
  readonly cancelledActionIds: Set<string>;
}

export default class InMemoryJobQueue implements IJobQueue, IExecutionOutbox {
  readonly actions: ActionJobPayload[] = [];
  readonly observations: ObserveJobPayload[] = [];
  readonly events: ExecutionDomainEvent[] = [];
  readonly grantRevokes: GrantRevokeJobPayload[] = [];
  readonly cancelledActionIds = new Set<string>();
  readonly operationLog: Array<{
    readonly op: 'cancel' | 'enqueue';
    readonly actionId: string;
  }> = [];
  private actionAbortControllers = new Map<string, AbortController>();
  private handlers?: ExecutionJobHandlers;

  snapshot(): QueueSnapshot {
    return {
      actions: [...this.actions],
      observations: [...this.observations],
      events: [...this.events],
      grantRevokes: [...this.grantRevokes],
      cancelledActionIds: new Set(this.cancelledActionIds),
    };
  }

  restore(snap: QueueSnapshot): void {
    this.actions.length = 0;
    this.actions.push(...snap.actions);
    this.observations.length = 0;
    this.observations.push(...snap.observations);
    this.events.length = 0;
    this.events.push(...snap.events);
    this.grantRevokes.length = 0;
    this.grantRevokes.push(...snap.grantRevokes);
    this.cancelledActionIds.clear();
    for (const id of snap.cancelledActionIds) {
      this.cancelledActionIds.add(id);
    }
  }

  async enqueueAction(request: ExecutionActionRequest): Promise<void> {
    this.operationLog.push({ op: 'enqueue', actionId: request.actionId });
    this.actions.push({
      actionId: request.actionId,
      executionId: request.executionId,
      kind: request.kind,
    });
    this.actionAbortControllers.set(request.actionId, new AbortController());
  }

  async enqueueObservation(
    request: ExecutionObservationRequest,
  ): Promise<void> {
    this.observations.push({ executionId: request.executionId });
  }

  async cancelAction(actionId: string): Promise<void> {
    this.operationLog.push({ op: 'cancel', actionId });
    this.cancelledActionIds.add(actionId);
    this.actionAbortControllers.get(actionId)?.abort(new Error('Cancelled'));
  }

  async enqueueEvent(event: ExecutionDomainEvent): Promise<void> {
    this.events.push(event);
  }

  async enqueueGrantRevoke(executionId: string): Promise<void> {
    if (!this.grantRevokes.some((g) => g.executionId === executionId)) {
      this.grantRevokes.push({ executionId });
    }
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
        if (this.cancelledActionIds.has(nextAct.actionId)) {
          continue;
        }
        const ctrl =
          this.actionAbortControllers.get(nextAct.actionId) ??
          new AbortController();
        await this.handlers.onAction(nextAct, ctrl.signal);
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

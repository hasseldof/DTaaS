export type ExecutionEventStatus =
  | 'starting'
  | 'running'
  | 'terminating'
  | 'completed'
  | 'failed'
  | 'terminated';

export interface ExecutionOutcomePayload {
  readonly reason: string;
  readonly detail: string | null;
  readonly exitCode: number | null;
  readonly at: string;
}

export interface SaveActionSummaryPayload {
  readonly actionId: string;
  readonly status: string;
  readonly exitCode: number | null;
  readonly failureReason: string | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

export interface ReachabilitySnapshotPayload {
  readonly isReachable: boolean;
  readonly lastObservedAt: string | null;
  readonly unreachableSince: string | null;
  readonly lastAttemptAt: string;
}

interface ExecutionEventBase {
  readonly eventId: string;
  readonly executionId: string;
  readonly ownerId: string;
  readonly dtId: string;
  readonly status: ExecutionEventStatus;
  readonly occurredAt: string;
}

export type ExecutionDomainEvent =
  | (ExecutionEventBase & {
      readonly eventType: 'execution.status_changed';
      readonly previousStatus: ExecutionEventStatus | null;
      readonly outcome: ExecutionOutcomePayload | null;
    })
  | (ExecutionEventBase & {
      readonly eventType: 'execution.save_updated';
      readonly save: SaveActionSummaryPayload;
    })
  | (ExecutionEventBase & {
      readonly eventType: 'execution.reachability_changed';
      readonly reachability: ReachabilitySnapshotPayload;
    });

export interface IExecutionEventPublisher {
  publish(event: ExecutionDomainEvent): Promise<void>;
}

import type { OwnerType, ReadScopeFilter } from '../../auth/auth.types.js';
import type {
  ExecutionActionRecord,
  ExecutionObservationRecord,
  ExecutionOutputEntry,
  ExecutionRecord,
  ExecutionResourceRecord,
} from '../executions.types.js';

export interface OutputQueryOptions {
  readonly afterId?: number;
  readonly limit?: number;
}

export interface ExecutionMeta {
  readonly id: string;
  readonly ownerType: OwnerType;
  readonly ownerId: string;
}

export interface ExecutionSnapshot {
  readonly execution: ExecutionRecord;
  readonly resources: readonly ExecutionResourceRecord[];
  readonly actionRuns: readonly ExecutionActionRecord[];
  readonly observation: ExecutionObservationRecord;
}

export interface ExecutionDetails extends ExecutionSnapshot {
  readonly output: readonly ExecutionOutputEntry[];
}

export interface ObservationSnapshot {
  readonly execution: ExecutionRecord;
  readonly resources: readonly ExecutionResourceRecord[];
  readonly observation: ExecutionObservationRecord;
  readonly unconfirmedScriptHandles: readonly string[];
}

export interface ObservationContext {
  readonly startTs: Date;
  readonly snapshot: ObservationSnapshot;
}

export interface IExecutionReadRepository {
  findMeta(id: string): Promise<ExecutionMeta | undefined>;
  findDetails(
    id: string,
    outputOpts?: OutputQueryOptions,
  ): Promise<ExecutionDetails | undefined>;
  list(filter: ReadScopeFilter): Promise<ExecutionSnapshot[]>;
  getObservationContext(
    executionId: string,
  ): Promise<ObservationContext | undefined>;
  listDue(limit: number): Promise<string[]>;
  hasActiveOrUnsettledForProvider(providerId: string): Promise<boolean>;
  exists(executionId: string): Promise<boolean>;
}

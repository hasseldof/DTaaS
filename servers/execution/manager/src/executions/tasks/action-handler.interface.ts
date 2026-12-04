import type { ResolvedSecrets } from '../../credentials/index.js';
import type { ResourceKind } from '../../provider-adapters/index.js';
import type {
  ExecutionActionKind,
  ExecutionActionRecord,
  ExecutionActionStatus,
  ExecutionRecord,
  ExecutionResourceRecord,
} from '../executions.types.js';
import type {
  ClaimedAction,
  FinishActionOutput,
} from '../interfaces/execution-repository.interface.js';

export interface ActionFence {
  markAttemptedMutation(): Promise<void>;
  recordResource(kind: ResourceKind, platformHandle: string): Promise<void>;
  recordScriptHandle(platformHandle: string): Promise<void>;
  markReleaseRequested(resourceIds: readonly string[]): Promise<void>;
}

export interface ActionHandlerContext {
  readonly execution: ExecutionRecord;
  readonly action: ExecutionActionRecord;
  readonly resources: readonly ExecutionResourceRecord[];
  readonly priorAttemptedMutation: boolean;
  readonly firstAttemptAt: Date;
  readonly priorProvisionSucceeded: boolean;
  readonly secrets: ResolvedSecrets;
  readonly fence: ActionFence;
}

export interface ActionHandlerResult {
  readonly status: Exclude<ExecutionActionStatus, 'pending' | 'running'>;
  readonly resultPhase?: 'pending' | 'running' | null;
  readonly exitCode?: number | null;
  readonly failureReason?: string | null;
  readonly failureDetail?: string | null;
  readonly output?: FinishActionOutput;
  readonly releasedResourceIds?: readonly string[];
}

export interface IActionHandler {
  readonly kinds: readonly ExecutionActionKind[];
  timeoutSec(execution: ExecutionRecord, kind: ExecutionActionKind): number;
  validate?(claim: ClaimedAction): ActionHandlerResult | null;
  bindingKeys(execution: ExecutionRecord): readonly string[];
  execute(
    ctx: ActionHandlerContext,
    signal: AbortSignal,
  ): Promise<ActionHandlerResult>;
}

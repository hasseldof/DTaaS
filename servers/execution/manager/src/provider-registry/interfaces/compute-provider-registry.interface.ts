import type { CallerIdentity } from '../../auth/index.js';
import type {
  ExecutionMode,
  InfrastructureSpec,
} from '../../dt-configuration/index.js';
import type { ComputeProviderRecord } from '../provider-registry.types.js';

export interface PlacementRequest {
  readonly mode: ExecutionMode;
  readonly infrastructure: InfrastructureSpec;
}

export interface IComputeProviderRegistry {
  selectForExecution(
    caller: CallerIdentity,
    request: PlacementRequest,
  ): Promise<ComputeProviderRecord>;
  findById(id: string): Promise<ComputeProviderRecord | undefined>;
  isActive(id: string): Promise<boolean>;
}

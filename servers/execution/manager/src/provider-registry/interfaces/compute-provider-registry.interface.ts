import type { CallerIdentity } from '../../auth/index.js';
import type { ComputeSpec } from '../../dt-configuration/index.js';
import type { ComputeProviderRecord } from '../provider-registry.types.js';

export interface IComputeProviderRegistry {
  selectForExecution(
    caller: CallerIdentity,
    computeSpec: ComputeSpec,
  ): Promise<ComputeProviderRecord>;
  findById(id: string): Promise<ComputeProviderRecord | undefined>;
  isActive(id: string): Promise<boolean>;
}

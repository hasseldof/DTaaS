import { Injectable } from '@nestjs/common';
import { AppError } from '../common/errors/app.error.js';
import type { ProviderKind } from '../provider-registry/index.js';
import DockerComputeProviderAdapter from './docker/docker.adapter.js';
import GitLabComputeProviderAdapter from './gitlab/gitlab.adapter.js';
import type {
  IComputeProviderAdapter,
  IComputeProviderAdapterRegistry,
  IProviderCapabilitiesLookup,
} from './interfaces/compute-provider-adapter.interface.js';
import type { ProviderCapabilities } from './provider-adapters.types.js';

@Injectable()
export default class ComputeProviderAdapterRegistry
  implements IComputeProviderAdapterRegistry, IProviderCapabilitiesLookup
{
  private readonly adapters: ReadonlyMap<ProviderKind, IComputeProviderAdapter>;

  constructor(
    dockerAdapter: DockerComputeProviderAdapter,
    gitlabAdapter: GitLabComputeProviderAdapter,
  ) {
    this.adapters = new Map<ProviderKind, IComputeProviderAdapter>([
      [dockerAdapter.kind, dockerAdapter],
      [gitlabAdapter.kind, gitlabAdapter],
    ]);
  }

  get(kind: ProviderKind): IComputeProviderAdapter {
    const adapter = this.adapters.get(kind);
    if (!adapter) {
      throw new AppError(
        'not_implemented',
        `No compute provider adapter is registered for kind "${kind}"`,
      );
    }
    return adapter;
  }

  getCapabilities(kind: ProviderKind): ProviderCapabilities {
    return this.get(kind).capabilities;
  }
}

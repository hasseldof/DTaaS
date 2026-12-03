import { Module } from '@nestjs/common';
import AssetsModule from '../assets/assets.module.js';
import ComputeProviderAdapterRegistry from './compute-provider-adapter.registry.js';
import DockerClientFactory from './docker/docker-client.factory.js';
import DockerComputeProviderAdapter from './docker/docker.adapter.js';
import GitLabComputeProviderAdapter from './gitlab/gitlab.adapter.js';
import GitLabClient from './gitlab/gitlab.client.js';
import {
  COMPUTE_PROVIDER_ADAPTER_REGISTRY,
  DOCKER_CLIENT_FACTORY,
  GITLAB_CLIENT,
} from './provider-adapters.tokens.js';

@Module({
  imports: [AssetsModule],
  providers: [
    DockerClientFactory,
    {
      provide: DOCKER_CLIENT_FACTORY,
      useExisting: DockerClientFactory,
    },
    GitLabClient,
    {
      provide: GITLAB_CLIENT,
      useExisting: GitLabClient,
    },
    DockerComputeProviderAdapter,
    GitLabComputeProviderAdapter,
    ComputeProviderAdapterRegistry,
    {
      provide: COMPUTE_PROVIDER_ADAPTER_REGISTRY,
      useExisting: ComputeProviderAdapterRegistry,
    },
  ],
  exports: [
    COMPUTE_PROVIDER_ADAPTER_REGISTRY,
    ComputeProviderAdapterRegistry,
    DockerComputeProviderAdapter,
    GitLabComputeProviderAdapter,
  ],
})
export default class ProviderAdaptersModule {}

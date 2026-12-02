import InMemoryComputeProviderRepository from '../../support/in-memory-compute-provider.repository.js';
import { defineComputeProviderRepositoryContract } from '../../contracts/compute-provider-repository.contract.js';

defineComputeProviderRepositoryContract(
  'InMemoryComputeProviderRepository',
  async () => ({
    repo: new InMemoryComputeProviderRepository(),
  }),
);

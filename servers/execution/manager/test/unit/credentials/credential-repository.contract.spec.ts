import InMemoryCredentialRepository from '../../support/in-memory-credential.repository.js';
import { defineCredentialRepositoryContract } from '../../contracts/credential-repository.contract.js';

defineCredentialRepositoryContract(
  'InMemoryCredentialRepository',
  async () => ({
    repo: new InMemoryCredentialRepository(),
  }),
);

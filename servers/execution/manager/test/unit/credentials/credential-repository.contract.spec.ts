import InMemoryCredentialRepository, {
  InMemoryCredentialUnitOfWork,
  InMemoryExecutionGrantRepository,
} from '../../support/in-memory-credential.repository.js';
import { defineCredentialRepositoryContract } from '../../contracts/credential-repository.contract.js';

defineCredentialRepositoryContract('InMemoryCredentialRepository', async () => {
  const repo = new InMemoryCredentialRepository();
  const grants = new InMemoryExecutionGrantRepository();
  const uow = new InMemoryCredentialUnitOfWork(repo, grants);
  return { repo, grants, uow };
});

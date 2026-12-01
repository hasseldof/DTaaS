import { InMemorySecretStore } from '../../../src/credentials/index.js';
import { defineSecretStoreContract } from '../../contracts/secret-store.contract.js';

defineSecretStoreContract('InMemorySecretStore', async () => ({
  store: new InMemorySecretStore(),
}));

import type { ICredentialTx } from './credential-repository.interface.js';

export interface ICredentialPurgeQueue {
  enqueueCredentialPurge(
    tx: ICredentialTx,
    credentialMetadataId: string,
  ): Promise<string | null>;
  startWorker(
    handler: (credentialMetadataId: string) => Promise<void>,
  ): Promise<void>;
  stop(): Promise<void>;
}

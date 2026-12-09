export interface ICredentialPurgeOutbox {
  schedulePurge(credentialMetadataId: string): Promise<void>;
}

export interface ICredentialPurgeQueue {
  startWorker(
    handler: (credentialMetadataId: string) => Promise<void>,
  ): Promise<void>;
  stop(): Promise<void>;
}

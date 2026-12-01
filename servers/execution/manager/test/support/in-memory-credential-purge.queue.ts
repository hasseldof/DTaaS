import type {
  ICredentialPurgeQueue,
  ICredentialTx,
} from '../../src/credentials/index.js';

export default class InMemoryCredentialPurgeQueue implements ICredentialPurgeQueue {
  readonly enqueued: string[] = [];
  private worker?: (id: string) => Promise<void>;

  async enqueueCredentialPurge(
    _tx: ICredentialTx,
    credentialMetadataId: string,
  ): Promise<string | null> {
    this.enqueued.push(credentialMetadataId);
    return `job-${this.enqueued.length}`;
  }

  async startWorker(
    handler: (credentialMetadataId: string) => Promise<void>,
  ): Promise<void> {
    this.worker = handler;
  }

  async drain(): Promise<void> {
    if (!this.worker) return;
    while (this.enqueued.length > 0) {
      const id = this.enqueued.shift()!;
      await this.worker(id);
    }
  }

  async stop(): Promise<void> {
    this.worker = undefined;
  }
}

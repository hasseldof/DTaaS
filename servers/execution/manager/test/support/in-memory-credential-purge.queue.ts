import type {
  ICredentialPurgeOutbox,
  ICredentialPurgeQueue,
} from '../../src/credentials/index.js';

export default class InMemoryCredentialPurgeQueue
  implements ICredentialPurgeQueue, ICredentialPurgeOutbox
{
  readonly enqueued: string[] = [];
  private worker?: (id: string) => Promise<void>;

  snapshot(): string[] {
    return [...this.enqueued];
  }

  restore(snap: string[]): void {
    this.enqueued.length = 0;
    this.enqueued.push(...snap);
  }

  async schedulePurge(credentialMetadataId: string): Promise<void> {
    this.enqueued.push(credentialMetadataId);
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

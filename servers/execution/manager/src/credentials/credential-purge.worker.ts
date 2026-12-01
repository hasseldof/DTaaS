import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { CREDENTIAL_PURGE_QUEUE } from './credentials.tokens.js';
import CredentialsService from './credentials.service.js';
import type { ICredentialPurgeQueue } from './interfaces/credential-purge-queue.interface.js';

@Injectable()
export default class CredentialPurgeWorker implements OnApplicationBootstrap {
  constructor(
    @Inject(CREDENTIAL_PURGE_QUEUE)
    private readonly queue: ICredentialPurgeQueue,
    private readonly credentialsService: CredentialsService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.startWorker((id) =>
      this.credentialsService.purgeDeletedSecret(id),
    );
  }
}

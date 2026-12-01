import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import { PgBoss } from 'pg-boss';
import { CONFIG_SERVICE, type IConfig } from '../../config/config.interface.js';
import type { ICredentialPurgeQueue } from '../interfaces/credential-purge-queue.interface.js';
import type { ICredentialTx } from '../interfaces/credential-repository.interface.js';

const CREDENTIAL_PURGE_QUEUE_NAME = 'credential-purge';

interface CredentialPurgePayload {
  readonly credentialMetadataId: string;
}

@Injectable()
export default class PgBossCredentialPurgeQueue
  implements ICredentialPurgeQueue, OnModuleDestroy
{
  private readonly logger = new Logger(PgBossCredentialPurgeQueue.name);
  private boss?: PgBoss;
  private startPromise?: Promise<PgBoss | undefined>;

  constructor(@Inject(CONFIG_SERVICE) private readonly config: IConfig) {}

  async enqueueCredentialPurge(
    tx: ICredentialTx,
    credentialMetadataId: string,
  ): Promise<string | null> {
    const boss = await this.ensureStarted();
    if (!boss) return null;
    return boss.send(
      CREDENTIAL_PURGE_QUEUE_NAME,
      { credentialMetadataId },
      { db: tx },
    );
  }

  async startWorker(
    handler: (credentialMetadataId: string) => Promise<void>,
  ): Promise<void> {
    const boss = await this.ensureStarted();
    if (!boss) return;
    await boss.work<CredentialPurgePayload>(
      CREDENTIAL_PURGE_QUEUE_NAME,
      async (jobs) => {
        for (const job of jobs) {
          await handler(job.data.credentialMetadataId);
        }
      },
    );
  }

  async stop(): Promise<void> {
    if (this.boss) {
      await this.boss.stop({ graceful: true, timeout: 3000 });
      this.boss = undefined;
      this.startPromise = undefined;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  private async ensureStarted(): Promise<PgBoss | undefined> {
    if (this.boss) return this.boss;
    const url = this.config.getDatabase().credentialsUrl;
    if (!url) return undefined;

    if (!this.startPromise) {
      this.startPromise = this.initBoss(url);
    }
    return this.startPromise;
  }

  private async initBoss(connectionString: string): Promise<PgBoss> {
    const boss = new PgBoss({
      connectionString,
      max: 4,
    });
    boss.on('error', (error) => {
      this.logger.error(`pg-boss credentials error: ${error.message}`);
    });
    await boss.start();
    await boss.createQueue(CREDENTIAL_PURGE_QUEUE_NAME, {
      retryLimit: 10,
      retryDelay: 5,
      retryBackoff: true,
      retryDelayMax: 300,
    });
    this.boss = boss;
    return boss;
  }
}

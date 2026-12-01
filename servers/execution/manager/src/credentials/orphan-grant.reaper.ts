import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { CLOCK_TOKEN, type IClock } from '../common/utils/clock.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import {
  CREDENTIAL_BROKER,
  CREDENTIAL_REPOSITORY,
  EXECUTION_EXISTENCE_CHECK,
} from './credentials.tokens.js';
import type { ICredentialBroker } from './interfaces/credential-broker.interface.js';
import type { ICredentialRepository } from './interfaces/credential-repository.interface.js';
import type { IExecutionExistenceCheck } from './interfaces/external-checks.interface.js';

@Injectable()
export default class OrphanGrantReaper
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(OrphanGrantReaper.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(CREDENTIAL_REPOSITORY)
    private readonly repo: ICredentialRepository,
    @Inject(CREDENTIAL_BROKER) private readonly broker: ICredentialBroker,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
    @Inject(CLOCK_TOKEN) private readonly clock: IClock,
    @Optional()
    @Inject(EXECUTION_EXISTENCE_CHECK)
    private readonly executionCheck?: IExecutionExistenceCheck,
  ) {}

  onApplicationBootstrap(): void {
    const { orphanGrantPollSec } = this.config.getCredentials();
    if (!this.config.getDatabase().credentialsUrl || !this.executionCheck) {
      return;
    }
    this.timer = setInterval(() => {
      void this.reapOrphanedGrants().catch((error: unknown) => {
        this.logger.warn(
          `Orphan grant reap pass failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }, orphanGrantPollSec * 1000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async reapOrphanedGrants(): Promise<number> {
    if (!this.executionCheck) return 0;
    const graceMs = this.config.getCredentials().orphanGrantGraceSec * 1000;
    const cutoff = new Date(this.clock.now().getTime() - graceMs);
    const candidateIds = await this.repo.findOrphanedGrantIds(cutoff);

    let reaped = 0;
    for (const executionId of candidateIds) {
      const exists = await this.executionCheck.exists(executionId);
      if (!exists) {
        await this.broker.revokeGrant(executionId);
        reaped += 1;
      }
    }
    return reaped;
  }
}

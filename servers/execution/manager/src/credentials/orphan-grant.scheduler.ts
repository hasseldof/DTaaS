import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { CLOCK_TOKEN, type IClock } from '../common/utils/clock.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import {
  EXECUTION_EXISTENCE_CHECK,
  EXECUTION_GRANT_READ_REPOSITORY,
  EXECUTION_GRANT_SERVICE,
} from './credentials.tokens.js';
import type { IExecutionGrantReadRepository } from './interfaces/credential-read-repository.interface.js';
import type { IExecutionGrantService } from './interfaces/execution-grant-service.interface.js';
import type { IExecutionExistenceCheck } from './interfaces/external-checks.interface.js';

@Injectable()
export default class OrphanGrantScheduler
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(OrphanGrantScheduler.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(
    @Inject(EXECUTION_GRANT_READ_REPOSITORY)
    private readonly grantReadRepo: IExecutionGrantReadRepository,
    @Inject(EXECUTION_GRANT_SERVICE)
    private readonly executionGrantService: IExecutionGrantService,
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
      void this.sweepOrphanedGrants().catch((error: unknown) => {
        this.logger.warn(
          `Orphan grant sweep pass failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }, orphanGrantPollSec * 1000);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async sweepOrphanedGrants(): Promise<number> {
    if (!this.executionCheck || this.running) return 0;
    this.running = true;
    try {
      const graceMs = this.config.getCredentials().orphanGrantGraceSec * 1000;
      const cutoff = new Date(this.clock.now().getTime() - graceMs);
      const candidateIds = await this.grantReadRepo.findOrphanedIds(cutoff);

      let revoked = 0;
      for (const executionId of candidateIds) {
        const exists = await this.executionCheck.exists(executionId);
        if (!exists) {
          await this.executionGrantService.revokeGrant(executionId);
          revoked += 1;
        }
      }
      return revoked;
    } finally {
      this.running = false;
    }
  }
}

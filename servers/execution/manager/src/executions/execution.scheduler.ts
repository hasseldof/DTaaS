import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import ExecutionReconciliationService from './execution-reconciliation.service.js';

@Injectable()
export default class ExecutionScheduler
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(ExecutionScheduler.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(
    private readonly reconciliationService: ExecutionReconciliationService,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.getDatabase().executionsUrl) return;
    const intervalMs = this.config.getExecutions().sweepIntervalMs;
    this.timer = setInterval(() => {
      void this.sweepDue();
    }, intervalMs);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async sweepDue(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.reconciliationService.sweepDue();
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Execution sweep pass failed: ${msg}`);
    } finally {
      this.running = false;
    }
  }
}

import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { Pool } from 'pg';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import { EXECUTIONS_PG_POOL } from '../database/database.tokens.js';
import ExecutionReconciler from './execution.reconciler.js';
import { EXECUTION_REPOSITORY } from './executions.tokens.js';
import type { IExecutionRepository } from './interfaces/execution-repository.interface.js';

const TICKER_BATCH_LIMIT = 50;

@Injectable()
export default class ExecutionTicker
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(ExecutionTicker.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(
    @Inject(EXECUTION_REPOSITORY) private readonly repo: IExecutionRepository,
    private readonly reconciler: ExecutionReconciler,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
    @Optional() @Inject(EXECUTIONS_PG_POOL) private readonly pool?: Pool,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.pool) return;
    const intervalMs = this.config.getExecutions().tickerIntervalMs;
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const dueIds = await this.repo.listDue(TICKER_BATCH_LIMIT);
      for (const id of dueIds) {
        await this.reconciler.reconcileIfDue(id);
      }

      await this.repo.takeDueObservations(TICKER_BATCH_LIMIT);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Execution ticker pass failed: ${msg}`);
    } finally {
      this.running = false;
    }
  }
}

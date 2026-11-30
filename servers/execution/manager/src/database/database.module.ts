import path from 'node:path';
import {
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { Pool } from 'pg';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import DatabaseHealthService from './database-health.service.js';
import {
  CREDENTIALS_PG_POOL,
  DATABASE_HEALTH_CHECKER,
  EXECUTIONS_PG_POOL,
  PROVIDERS_PG_POOL,
} from './database.tokens.js';
import { runMigrations } from './migration.runner.js';

const MIGRATION_LOCK_KEYS = {
  executions: 4_004_001,
  credentials: 4_004_002,
  providers: 4_004_003,
} as const;

function createPool(url: string | undefined, max: number): Pool | undefined {
  if (!url) return undefined;
  return new Pool({ connectionString: url, max });
}

function migrationsPath(
  context: 'executions' | 'credentials' | 'providers',
): string {
  return path.resolve(process.cwd(), 'migrations', context);
}

@Global()
@Module({
  providers: [
    {
      provide: EXECUTIONS_PG_POOL,
      inject: [CONFIG_SERVICE],
      useFactory: (config: IConfig) =>
        createPool(
          config.getDatabase().executionsUrl,
          config.getDatabase().poolMax,
        ),
    },
    {
      provide: CREDENTIALS_PG_POOL,
      inject: [CONFIG_SERVICE],
      useFactory: (config: IConfig) =>
        createPool(
          config.getDatabase().credentialsUrl,
          config.getDatabase().poolMax,
        ),
    },
    {
      provide: PROVIDERS_PG_POOL,
      inject: [CONFIG_SERVICE],
      useFactory: (config: IConfig) =>
        createPool(
          config.getDatabase().providersUrl,
          config.getDatabase().poolMax,
        ),
    },
    DatabaseHealthService,
    { provide: DATABASE_HEALTH_CHECKER, useExisting: DatabaseHealthService },
  ],
  exports: [
    EXECUTIONS_PG_POOL,
    CREDENTIALS_PG_POOL,
    PROVIDERS_PG_POOL,
    DATABASE_HEALTH_CHECKER,
    DatabaseHealthService,
  ],
})
export default class DatabaseModule
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(DatabaseModule.name);

  constructor(
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
    @Optional()
    @Inject(EXECUTIONS_PG_POOL)
    private readonly executionsPool?: Pool,
    @Optional()
    @Inject(CREDENTIALS_PG_POOL)
    private readonly credentialsPool?: Pool,
    @Optional()
    @Inject(PROVIDERS_PG_POOL)
    private readonly providersPool?: Pool,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.getDatabase().autoMigrate) return;

    await this.migrateIfPresent(
      'executions',
      this.executionsPool,
      MIGRATION_LOCK_KEYS.executions,
    );
    await this.migrateIfPresent(
      'credentials',
      this.credentialsPool,
      MIGRATION_LOCK_KEYS.credentials,
    );
    await this.migrateIfPresent(
      'providers',
      this.providersPool,
      MIGRATION_LOCK_KEYS.providers,
    );
  }

  async onModuleDestroy(): Promise<void> {
    const pools = [
      this.executionsPool,
      this.credentialsPool,
      this.providersPool,
    ].filter((pool): pool is Pool => pool !== undefined);
    await Promise.all(pools.map((pool) => pool.end()));
  }

  private async migrateIfPresent(
    context: 'executions' | 'credentials' | 'providers',
    pool: Pool | undefined,
    lockKey: number,
  ): Promise<void> {
    if (pool === undefined) return;
    const applied = await runMigrations(pool, migrationsPath(context), lockKey);
    if (applied.length > 0) {
      this.logger.log(
        `Applied ${applied.length} migration(s) to ${context}: ${applied.join(', ')}`,
      );
    }
  }
}

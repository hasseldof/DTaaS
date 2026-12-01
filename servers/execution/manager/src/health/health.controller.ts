import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Optional,
} from '@nestjs/common';
import { Public } from '../common/decorators/public.decorator.js';
import { AppError } from '../common/errors/app.error.js';
import { type ISecretStore, SECRET_STORE } from '../credentials/index.js';
import {
  DATABASE_HEALTH_CHECKER,
  type IDatabaseHealthChecker,
} from '../database/database.tokens.js';
import {
  type IReadinessCheck,
  READINESS_CHECKS,
} from './readiness-check.interface.js';

export interface LivenessResponse {
  readonly status: 'ok';
}

export interface ReadinessResponse {
  readonly status: 'ready';
  readonly checks: Readonly<Record<string, boolean>>;
}

@Controller('health')
export default class HealthController {
  constructor(
    @Inject(DATABASE_HEALTH_CHECKER)
    private readonly dbHealth: IDatabaseHealthChecker,
    @Optional()
    @Inject(SECRET_STORE)
    private readonly secretStore?: ISecretStore,
    @Optional()
    @Inject(READINESS_CHECKS)
    private readonly extraChecks: readonly IReadinessCheck[] = [],
  ) {}

  @Public()
  @Get('live')
  @HttpCode(HttpStatus.OK)
  live(): LivenessResponse {
    return { status: 'ok' };
  }

  @Public()
  @Get('ready')
  @HttpCode(HttpStatus.OK)
  async ready(): Promise<ReadinessResponse> {
    const dbChecks = await this.dbHealth.checkAll();
    const secretStoreHealthy = this.secretStore
      ? await this.secretStore.healthCheck().catch(() => false)
      : undefined;
    const extraResults = await Promise.all(
      this.extraChecks.map(
        async (item): Promise<readonly [string, boolean]> => {
          try {
            return [item.name, await item.check()];
          } catch {
            return [item.name, false];
          }
        },
      ),
    );

    const checks: Record<string, boolean> = {
      ...dbChecks,
      ...(secretStoreHealthy !== undefined
        ? { secretStore: secretStoreHealthy }
        : {}),
      ...Object.fromEntries(extraResults),
    };

    const allHealthy = Object.values(checks).every(Boolean);
    if (!allHealthy) {
      const failing = Object.entries(checks)
        .filter(([, ok]) => !ok)
        .map(([name]) => name)
        .join(', ');
      throw new AppError(
        'service_unavailable',
        `Service dependencies are not ready: ${failing}`,
      );
    }

    return { status: 'ready', checks };
  }
}

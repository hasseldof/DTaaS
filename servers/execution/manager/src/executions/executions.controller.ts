import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { type CallerIdentity, CurrentCaller } from '../auth/index.js';
import { AppError } from '../common/errors/app.error.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import ExecutionsService from './executions.service.js';
import type {
  ExecutionDetailsDto,
  ExecutionSummaryDto,
} from './executions.types.js';

interface ResponseLike {
  setHeader(name: string, value: string): void;
}

function parseOptionalNonNegInt(
  raw: string | undefined,
  field: string,
): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new AppError(
      'bad_request',
      `Query parameter "${field}" must be a non-negative integer`,
    );
  }
  return Number(raw);
}

@Controller()
export default class ExecutionsController {
  constructor(
    private readonly executionsService: ExecutionsService,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
  ) {}

  @Post('me/executions')
  @HttpCode(HttpStatus.ACCEPTED)
  async start(
    @CurrentCaller() caller: CallerIdentity,
    @Body() rawBody: unknown,
    @Res({ passthrough: true }) res: ResponseLike,
  ): Promise<ExecutionSummaryDto> {
    if (
      typeof rawBody !== 'string' &&
      (typeof rawBody !== 'object' ||
        rawBody === null ||
        Array.isArray(rawBody))
    ) {
      throw new AppError(
        'bad_request',
        'Request body must be a DT configuration YAML string or JSON object',
      );
    }
    const created = await this.executionsService.requestStart(
      caller,
      rawBody as string | Record<string, unknown>,
    );
    const prefix = this.config.getServer().routePrefix;
    const base = prefix ? `/${prefix}` : '';
    res.setHeader('Location', `${base}/executions/${created.id}`);
    return created;
  }

  @Get('me/executions')
  listMine(
    @CurrentCaller() caller: CallerIdentity,
  ): Promise<ExecutionSummaryDto[]> {
    return this.executionsService.listExecutions(caller);
  }

  @Get('executions')
  listAll(
    @CurrentCaller() caller: CallerIdentity,
  ): Promise<ExecutionSummaryDto[]> {
    return this.executionsService.listExecutions(caller);
  }

  @Get('executions/:id')
  getOne(
    @CurrentCaller() caller: CallerIdentity,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('outputAfterId') rawAfterId?: string,
    @Query('outputLimit') rawLimit?: string,
  ): Promise<ExecutionDetailsDto> {
    return this.executionsService.getExecution(caller, id, {
      afterId: parseOptionalNonNegInt(rawAfterId, 'outputAfterId'),
      limit: parseOptionalNonNegInt(rawLimit, 'outputLimit'),
    });
  }

  @Post('executions/:id/save')
  @HttpCode(HttpStatus.ACCEPTED)
  requestSave(
    @CurrentCaller() caller: CallerIdentity,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ readonly actionId: string; readonly executionId: string }> {
    return this.executionsService.requestSave(caller, id);
  }

  @Post('executions/:id/terminate')
  @HttpCode(HttpStatus.ACCEPTED)
  requestTermination(
    @CurrentCaller() caller: CallerIdentity,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ExecutionDetailsDto> {
    return this.executionsService.requestTermination(caller, id);
  }
}

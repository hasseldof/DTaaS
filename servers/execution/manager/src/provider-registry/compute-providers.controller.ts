import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
} from '@nestjs/common';
import { type CallerIdentity, CurrentCaller } from '../auth/index.js';
import ZodValidationPipe from '../common/pipes/zod-validation.pipe.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import ComputeProvidersService from './compute-providers.service.js';
import {
  type CreateComputeProviderDto,
  createComputeProviderDtoSchema,
  type UpdateComputeProviderDto,
  updateComputeProviderDtoSchema,
} from './dto/compute-providers.dto.js';
import type { ComputeProviderRecord } from './provider-registry.types.js';

interface ResponseLike {
  setHeader(name: string, value: string): void;
}

@Controller()
export default class ComputeProvidersController {
  constructor(
    private readonly providersService: ComputeProvidersService,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
  ) {}

  @Post('me/compute-providers')
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentCaller() caller: CallerIdentity,
    @Body(new ZodValidationPipe(createComputeProviderDtoSchema))
    dto: CreateComputeProviderDto,
    @Res({ passthrough: true }) res: ResponseLike,
  ): Promise<ComputeProviderRecord> {
    const created = await this.providersService.create(caller, dto);
    const prefix = this.config.getServer().routePrefix;
    const base = prefix ? `/${prefix}` : '';
    res.setHeader('Location', `${base}/compute-providers/${created.id}`);
    return created;
  }

  @Get('me/compute-providers')
  listMine(
    @CurrentCaller() caller: CallerIdentity,
  ): Promise<ComputeProviderRecord[]> {
    return this.providersService.list(caller, 'me');
  }

  @Get('platform/compute-providers')
  listPlatform(
    @CurrentCaller() caller: CallerIdentity,
  ): Promise<ComputeProviderRecord[]> {
    return this.providersService.list(caller, 'platform');
  }

  @Get('compute-providers')
  listAll(
    @CurrentCaller() caller: CallerIdentity,
  ): Promise<ComputeProviderRecord[]> {
    return this.providersService.list(caller, 'all');
  }

  @Get('compute-providers/:id')
  getOne(
    @CurrentCaller() caller: CallerIdentity,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ComputeProviderRecord> {
    return this.providersService.getById(caller, id);
  }

  @Patch('compute-providers/:id')
  update(
    @CurrentCaller() caller: CallerIdentity,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateComputeProviderDtoSchema))
    dto: UpdateComputeProviderDto,
  ): Promise<ComputeProviderRecord> {
    return this.providersService.update(caller, id, dto);
  }

  @Delete('compute-providers/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(
    @CurrentCaller() caller: CallerIdentity,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.providersService.delete(caller, id);
  }
}

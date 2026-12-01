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
  Post,
  Put,
  Res,
} from '@nestjs/common';
import { type CallerIdentity, CurrentCaller } from '../auth/index.js';
import ZodValidationPipe from '../common/pipes/zod-validation.pipe.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import CredentialsService from './credentials.service.js';
import type {
  CredentialMetadata,
  DeleteCredentialResult,
} from './credentials.types.js';
import {
  type CreateCredentialDto,
  createCredentialDtoSchema,
  type RotateCredentialDto,
  rotateCredentialDtoSchema,
} from './dto/credentials.dto.js';

interface ResponseLike {
  setHeader(name: string, value: string): void;
}

@Controller()
export default class CredentialsController {
  constructor(
    private readonly credentialsService: CredentialsService,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
  ) {}

  @Post('me/credentials')
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentCaller() caller: CallerIdentity,
    @Body(new ZodValidationPipe(createCredentialDtoSchema))
    dto: CreateCredentialDto,
    @Res({ passthrough: true }) res: ResponseLike,
  ): Promise<CredentialMetadata> {
    const created = await this.credentialsService.enroll(caller, dto);
    const prefix = this.config.getServer().routePrefix;
    const base = prefix ? `/${prefix}` : '';
    res.setHeader('Location', `${base}/credentials/${created.id}`);
    return created;
  }

  @Get('me/credentials')
  listMine(
    @CurrentCaller() caller: CallerIdentity,
  ): Promise<CredentialMetadata[]> {
    return this.credentialsService.list(caller, 'me');
  }

  @Get('platform/credentials')
  listPlatform(
    @CurrentCaller() caller: CallerIdentity,
  ): Promise<CredentialMetadata[]> {
    return this.credentialsService.list(caller, 'platform');
  }

  @Get('credentials')
  listAll(
    @CurrentCaller() caller: CallerIdentity,
  ): Promise<CredentialMetadata[]> {
    return this.credentialsService.list(caller, 'all');
  }

  @Get('credentials/:id')
  getOne(
    @CurrentCaller() caller: CallerIdentity,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CredentialMetadata> {
    return this.credentialsService.getById(caller, id);
  }

  @Put('credentials/:id/secret')
  rotateSecret(
    @CurrentCaller() caller: CallerIdentity,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(rotateCredentialDtoSchema))
    dto: RotateCredentialDto,
  ): Promise<CredentialMetadata> {
    return this.credentialsService.rotate(caller, id, dto.payload);
  }

  @Delete('credentials/:id')
  delete(
    @CurrentCaller() caller: CallerIdentity,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<DeleteCredentialResult> {
    return this.credentialsService.delete(caller, id);
  }
}

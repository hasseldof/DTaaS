import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AUTHORIZATION_POLICY,
  type CallerIdentity,
  HttpAuthzMapper,
  type IAuthorizationPolicy,
} from '../auth/index.js';
import { AppError } from '../common/errors/app.error.js';
import { CLOCK_TOKEN, type IClock } from '../common/utils/clock.js';
import { generateUuidV7 } from '../common/utils/uuidv7.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import {
  CREDENTIAL_BROKER,
  type ICredentialBroker,
  type IComputeProviderCredentialCheck,
} from '../credentials/index.js';
import type { ComputeSpec } from '../dt-configuration/index.js';
import {
  type CreateComputeProviderDto,
  type UpdateComputeProviderDto,
  validateProviderConfig,
} from './dto/compute-providers.dto.js';
import type { IComputeProviderRegistry } from './interfaces/compute-provider-registry.interface.js';
import type {
  IComputeProviderRepository,
  ProviderListScope,
  SyncComputeProviderInput,
} from './interfaces/compute-provider-repository.interface.js';
import type { IExecutionProviderReferenceCheck } from './interfaces/execution-provider-reference-check.interface.js';
import { evaluatePlacement } from './placement.evaluator.js';
import { loadPlatformProvidersFile } from './platform-providers.loader.js';
import {
  COMPUTE_PROVIDER_REPOSITORY,
  EXECUTION_PROVIDER_REFERENCE_CHECK,
} from './provider-registry.tokens.js';
import type {
  ComputeProviderPatch,
  ComputeProviderRecord,
} from './provider-registry.types.js';

@Injectable()
export default class ComputeProvidersService
  implements IComputeProviderRegistry, IComputeProviderCredentialCheck
{
  constructor(
    @Inject(COMPUTE_PROVIDER_REPOSITORY)
    private readonly repo: IComputeProviderRepository,
    @Inject(CREDENTIAL_BROKER)
    private readonly credentialBroker: ICredentialBroker,
    @Inject(AUTHORIZATION_POLICY)
    private readonly authz: IAuthorizationPolicy,
    private readonly authzMapper: HttpAuthzMapper,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
    @Inject(CLOCK_TOKEN) private readonly clock: IClock,
    @Optional()
    @Inject(EXECUTION_PROVIDER_REFERENCE_CHECK)
    private readonly executionCheck?: IExecutionProviderReferenceCheck,
  ) {}

  async syncConfiguredProviders(): Promise<void> {
    const entries = loadPlatformProvidersFile(
      this.config.getProviderRegistry().file,
    );
    const resolved: SyncComputeProviderInput[] = [];

    for (const entry of entries) {
      let credentialMetadataId: string | null = null;
      if (entry.credentialName) {
        credentialMetadataId =
          await this.credentialBroker.resolveConfiguredCredentialId(
            { ownerType: 'platform', ownerId: null },
            entry.credentialName,
          );
        await this.credentialBroker.validateComputeProviderCredential(
          { ownerType: 'platform', ownerId: null },
          credentialMetadataId,
        );
      }
      resolved.push({
        name: entry.name,
        displayName: entry.displayName,
        providerKind: entry.providerKind,
        os: entry.os,
        arch: entry.arch,
        isContinuousSupported: entry.isContinuousSupported,
        maxJobDurationSec: entry.maxJobDurationSec,
        priority: entry.priority,
        capabilities: entry.capabilities,
        config: entry.config,
        credentialMetadataId,
      });
    }

    const existingConfigured = await this.repo.listConfigured();
    const activeNames = new Set(resolved.map((e) => e.name));
    const protectedIds: string[] = [];
    if (this.executionCheck) {
      for (const item of existingConfigured) {
        if (activeNames.has(item.name)) continue;
        if (await this.executionCheck.hasActiveOrUnsettledExecutions(item.id)) {
          protectedIds.push(item.id);
        }
      }
    }

    await this.repo.syncConfigured(resolved, this.clock.now(), protectedIds);
  }

  async disableByDeletedCredentials(
    credentialIds: readonly string[],
  ): Promise<number> {
    return this.repo.disableByCredentialIds(credentialIds, this.clock.now());
  }

  async selectForExecution(
    caller: CallerIdentity,
    computeSpec: ComputeSpec,
  ): Promise<ComputeProviderRecord> {
    const filter = this.authz.readableComputeProviderFilter(caller);
    const visible = await this.repo.list(filter, 'all');
    return evaluatePlacement(caller, visible, computeSpec, this.authz);
  }

  async findById(id: string): Promise<ComputeProviderRecord | undefined> {
    return this.repo.findById(id);
  }

  async isActive(id: string): Promise<boolean> {
    const provider = await this.repo.findById(id);
    return (
      provider !== undefined &&
      provider.status === 'ready' &&
      provider.deletingAt === null
    );
  }

  async isCredentialReferenced(credentialMetadataId: string): Promise<boolean> {
    return this.repo.existsByCredentialId(credentialMetadataId);
  }

  async create(
    caller: CallerIdentity,
    dto: CreateComputeProviderDto,
  ): Promise<ComputeProviderRecord> {
    if (dto.providerKind === 'gitlab' && dto.isContinuousSupported === true) {
      throw new AppError(
        'bad_request',
        'GitLab compute providers do not support continuous executions',
      );
    }
    const validatedConfig = validateProviderConfig(
      dto.providerKind,
      dto.config,
    );
    const credentialMetadataId = dto.credentialMetadataId ?? null;
    if (credentialMetadataId) {
      await this.credentialBroker.validateComputeProviderCredential(
        { ownerType: 'user', ownerId: caller.sub },
        credentialMetadataId,
      );
    }

    const now = this.clock.now();
    const id = generateUuidV7(now.getTime());
    const inserted = await this.repo.insert({
      id,
      name: dto.name,
      displayName: dto.displayName ?? dto.name,
      ownerType: 'user',
      ownerId: caller.sub,
      providerKind: dto.providerKind,
      os: dto.os,
      arch: dto.arch,
      isContinuousSupported:
        dto.isContinuousSupported ?? dto.providerKind === 'docker',
      maxJobDurationSec: dto.maxJobDurationSec,
      priority: dto.priority,
      capabilities: dto.capabilities,
      config: validatedConfig,
      credentialMetadataId,
      managedBy: 'api',
      status: 'ready',
      createdAt: now,
      updatedAt: now,
    });

    if (credentialMetadataId) {
      try {
        await this.credentialBroker.validateComputeProviderCredential(
          { ownerType: 'user', ownerId: caller.sub },
          credentialMetadataId,
        );
      } catch {
        await this.repo.deleteById(inserted.id).catch(() => {});
        throw new AppError(
          'conflict',
          'Referenced credential became unavailable during registration',
        );
      }
    }

    return inserted;
  }

  async list(
    caller: CallerIdentity,
    scope: ProviderListScope,
  ): Promise<ComputeProviderRecord[]> {
    const filter = this.authz.readableComputeProviderFilter(caller);
    return this.repo.list(filter, scope);
  }

  async getById(
    caller: CallerIdentity,
    id: string,
  ): Promise<ComputeProviderRecord> {
    const provider = await this.repo.findById(id);
    if (!provider) {
      throw new AppError('not_found', 'Compute provider was not found');
    }
    this.authzMapper.assertAllowed(
      this.authz.canViewComputeProvider(caller, provider),
      'Compute provider',
    );
    return provider;
  }

  async update(
    caller: CallerIdentity,
    id: string,
    dto: UpdateComputeProviderDto,
  ): Promise<ComputeProviderRecord> {
    const existing = await this.repo.findById(id);
    if (!existing) {
      throw new AppError('not_found', 'Compute provider was not found');
    }
    this.authzMapper.assertAllowed(
      this.authz.canMutateComputeProvider(caller, existing),
      'Compute provider',
    );
    if (existing.managedBy === 'config') {
      throw new AppError(
        'forbidden',
        'Platform-configured compute providers cannot be modified via REST',
      );
    }
    if (
      existing.providerKind === 'gitlab' &&
      dto.isContinuousSupported === true
    ) {
      throw new AppError(
        'bad_request',
        'GitLab compute providers do not support continuous executions',
      );
    }

    const validatedConfig = dto.config
      ? validateProviderConfig(existing.providerKind, dto.config)
      : undefined;

    const credChanged =
      dto.credentialMetadataId !== undefined &&
      dto.credentialMetadataId !== existing.credentialMetadataId;

    if (credChanged && dto.credentialMetadataId) {
      await this.credentialBroker.validateComputeProviderCredential(
        { ownerType: 'user', ownerId: caller.sub },
        dto.credentialMetadataId,
      );
    }

    const patch: ComputeProviderPatch = {
      displayName: dto.displayName,
      os: dto.os,
      arch: dto.arch,
      isContinuousSupported: dto.isContinuousSupported,
      maxJobDurationSec: dto.maxJobDurationSec,
      priority: dto.priority,
      capabilities: dto.capabilities,
      config: validatedConfig,
      credentialMetadataId: dto.credentialMetadataId,
      status: dto.status,
    };

    const updated = await this.repo.update(id, patch, this.clock.now());

    if (credChanged && dto.credentialMetadataId) {
      try {
        await this.credentialBroker.validateComputeProviderCredential(
          { ownerType: 'user', ownerId: caller.sub },
          dto.credentialMetadataId,
        );
      } catch {
        await this.repo
          .update(
            id,
            { credentialMetadataId: existing.credentialMetadataId },
            this.clock.now(),
          )
          .catch(() => {});
        throw new AppError(
          'conflict',
          'Referenced credential became unavailable during update',
        );
      }
    }

    return updated;
  }

  async delete(caller: CallerIdentity, id: string): Promise<void> {
    const existing = await this.repo.findById(id);
    if (!existing) {
      throw new AppError('not_found', 'Compute provider was not found');
    }
    this.authzMapper.assertAllowed(
      this.authz.canMutateComputeProvider(caller, existing),
      'Compute provider',
    );
    if (existing.managedBy === 'config') {
      throw new AppError(
        'forbidden',
        'Platform-configured compute providers cannot be deleted via REST',
      );
    }

    const ttlSec = this.config.getProviderRegistry().deleteMarkerTtlSec;
    const expectedDeletingAt = await this.repo.markDeleting(id, ttlSec);
    if (!expectedDeletingAt) {
      throw new AppError(
        'conflict',
        'Compute provider deletion is already in progress',
      );
    }

    const inUse = this.executionCheck
      ? await this.executionCheck.hasActiveOrUnsettledExecutions(id)
      : false;

    if (inUse) {
      await this.repo.clearDeleting(id, expectedDeletingAt);
      throw new AppError(
        'conflict',
        'Compute provider is in use by active executions or ended executions with unreleased resources',
      );
    }

    const deleted = await this.repo.deleteById(id, expectedDeletingAt);
    if (!deleted) {
      throw new AppError(
        'conflict',
        'Compute provider deletion lock expired before completion',
      );
    }
  }
}

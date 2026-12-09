import { Inject, Injectable } from '@nestjs/common';
import {
  AUTHORIZATION_POLICY,
  type CallerIdentity,
  type IAuthorizationPolicy,
} from '../auth/index.js';
import { EntityForbiddenError } from '../common/errors/domain.error.js';
import { CLOCK_TOKEN, type IClock } from '../common/utils/clock.js';
import {
  extractNormalizedUriHost,
  normalizeRegistryHost,
} from '../common/utils/host-normalizer.js';
import {
  type CredentialRef,
  isDirectPhysicalTwinConnection,
  type NormalizedDtConfig,
} from '../dt-configuration/index.js';
import {
  CredentialBindingConflictError,
  CredentialBindingError,
  CredentialNotFoundError,
  CredentialUnavailableError,
  SecretPayloadInvalidError,
} from './credentials.errors.js';
import {
  CREDENTIAL_READ_REPOSITORY,
  CREDENTIAL_UNIT_OF_WORK,
  EXECUTION_GRANT_READ_REPOSITORY,
  SECRET_STORE,
} from './credentials.tokens.js';
import type {
  CreateGrantProviderInput,
  CredentialDomain,
  ExecutionGrantBindingRecord,
  ExecutionGrantSummary,
  ResolvedSecrets,
  StoredCredentialMetadata,
} from './credentials.types.js';
import type {
  ICredentialReadRepository,
  IExecutionGrantReadRepository,
} from './interfaces/credential-read-repository.interface.js';
import type {
  ICredentialTxRepository,
  ICredentialUnitOfWork,
} from './interfaces/credential-unit-of-work.interface.js';
import type { IExecutionGrantService } from './interfaces/execution-grant-service.interface.js';
import type { ISecretStore } from './interfaces/secret-store.interface.js';

interface RequiredCredentialRequest {
  readonly bindingKey: string;
  readonly ref: CredentialRef;
  readonly expectedDomain: CredentialDomain;
  readonly expectedHost?: string;
}

function collectConfigCredentialRequests(
  config: NormalizedDtConfig,
): RequiredCredentialRequest[] {
  const requests: RequiredCredentialRequest[] = [];

  if (config.infrastructure.imagePullCredentialRef) {
    requests.push({
      bindingKey: 'image_registry',
      ref: config.infrastructure.imagePullCredentialRef,
      expectedDomain: 'container_registry',
      expectedHost: normalizeRegistryHost(config.infrastructure.image),
    });
  }

  for (const asset of config.assets) {
    if (asset.mode === 'stage') {
      if (asset.source.type !== 'git' || !asset.source.credentialRef) continue;
      requests.push({
        bindingKey: `staged:${asset.name}`,
        ref: asset.source.credentialRef,
        expectedDomain: 'asset_store',
        expectedHost: extractNormalizedUriHost(asset.source.uri, 'asset_store'),
      });
    } else if (asset.source.credentialRef) {
      requests.push({
        bindingKey: `linked:${asset.name}`,
        ref: asset.source.credentialRef,
        expectedDomain: 'asset_store',
        expectedHost: extractNormalizedUriHost(asset.source.uri, 'asset_store'),
      });
    }
  }

  for (const svc of config.externalServices) {
    if (!svc.credentialRef) continue;
    requests.push({
      bindingKey: `external_service:${svc.name}`,
      ref: svc.credentialRef,
      expectedDomain: 'external_service',
      expectedHost: extractNormalizedUriHost(svc.endpoint, 'external_service'),
    });
  }

  for (const pt of config.physicalTwins) {
    pt.connections?.forEach((conn, connIndex) => {
      if (!isDirectPhysicalTwinConnection(conn) || !conn.credentialRef) return;
      requests.push({
        bindingKey: `physical_twin:${pt.name}:${connIndex}`,
        ref: conn.credentialRef,
        expectedDomain: 'physical_twin',
        expectedHost: extractNormalizedUriHost(conn.endpoint, 'physical_twin'),
      });
    });
  }

  return requests;
}

@Injectable()
export default class ExecutionGrantService implements IExecutionGrantService {
  constructor(
    @Inject(CREDENTIAL_READ_REPOSITORY)
    private readonly credentialReadRepo: ICredentialReadRepository,
    @Inject(EXECUTION_GRANT_READ_REPOSITORY)
    private readonly grantReadRepo: IExecutionGrantReadRepository,
    @Inject(CREDENTIAL_UNIT_OF_WORK)
    private readonly uow: ICredentialUnitOfWork,
    @Inject(SECRET_STORE) private readonly secretStore: ISecretStore,
    @Inject(AUTHORIZATION_POLICY)
    private readonly authz: IAuthorizationPolicy,
    @Inject(CLOCK_TOKEN) private readonly clock: IClock,
  ) {}

  async createGrant(
    executionId: string,
    caller: CallerIdentity,
    config: NormalizedDtConfig,
    provider: CreateGrantProviderInput,
  ): Promise<ExecutionGrantSummary> {
    const requests = collectConfigCredentialRequests(config);
    const bindings: ExecutionGrantBindingRecord[] = [];
    const uniqueCredIds = new Set<string>();

    await this.uow.run(async ({ credentials, grants }) => {
      if (provider.credentialMetadataId) {
        const provCred = await credentials.findById(
          provider.credentialMetadataId,
        );
        if (
          !provCred ||
          provCred.domain !== 'compute_provider' ||
          provCred.ownerType !== provider.ownerType ||
          provCred.ownerId !== provider.ownerId
        ) {
          throw new CredentialBindingConflictError(
            'Compute provider credential is unavailable',
          );
        }
        uniqueCredIds.add(provCred.id);
        bindings.push({
          executionId,
          bindingKey: 'compute_provider',
          credentialMetadataId: provCred.id,
          domain: 'compute_provider',
        });
      }

      for (const req of requests) {
        const meta = await this.resolveUserRequest(credentials, caller, req);
        uniqueCredIds.add(meta.id);
        bindings.push({
          executionId,
          bindingKey: req.bindingKey,
          credentialMetadataId: meta.id,
          domain: req.expectedDomain,
        });
      }

      const allActive = await credentials.ensureActiveForBinding([
        ...uniqueCredIds,
      ]);
      if (!allActive) {
        throw new CredentialBindingConflictError(
          'A referenced credential is being deleted and cannot be bound',
        );
      }

      await grants.create(executionId, this.clock.now(), bindings);
    });

    return {
      executionId,
      bindingKeys: bindings.map((b) => b.bindingKey),
    };
  }

  async resolveForExecution(
    executionId: string,
    bindingKeys: readonly string[],
  ): Promise<ResolvedSecrets> {
    if (bindingKeys.length === 0) return {};

    const grant = await this.grantReadRepo.findByExecutionId(executionId);
    if (!grant || grant.revokedAt !== null) {
      throw new CredentialUnavailableError(
        bindingKeys[0],
        bindingKeys[0] === 'compute_provider'
          ? 'compute_provider'
          : 'external_service',
        `Execution grant for "${executionId}" is missing or revoked`,
      );
    }

    const byKey = new Map(grant.bindings.map((b) => [b.bindingKey, b]));
    const resolved: Record<string, ResolvedSecrets[string]> = {};

    for (const key of bindingKeys) {
      const binding = byKey.get(key);
      if (!binding) continue;
      const meta = await this.credentialReadRepo.findById(
        binding.credentialMetadataId,
      );
      if (!meta) {
        throw new CredentialUnavailableError(
          key,
          binding.domain,
          `Bound credential metadata for "${key}" is unavailable`,
        );
      }
      try {
        const secret = await this.secretStore.read(
          meta.secretRef,
          meta.payloadKind,
        );
        resolved[key] = secret.payload;
      } catch (error: unknown) {
        if (error instanceof SecretPayloadInvalidError) {
          throw new CredentialUnavailableError(
            key,
            binding.domain,
            `Bound secret payload for "${key}" is invalid or missing`,
          );
        }
        throw error;
      }
    }

    return resolved;
  }

  async revokeGrant(executionId: string): Promise<void> {
    await this.uow.run(({ grants }) =>
      grants.revoke(executionId, this.clock.now()),
    );
  }

  private async resolveUserRequest(
    credentials: ICredentialTxRepository,
    caller: CallerIdentity,
    req: RequiredCredentialRequest,
  ): Promise<StoredCredentialMetadata> {
    const ownerId = req.ref.scope === 'user' ? caller.sub : null;
    const meta = await credentials.findActiveByName(
      req.ref.scope,
      ownerId,
      req.ref.name,
    );
    if (!meta) {
      throw new CredentialBindingError(
        'not_found',
        `Referenced credential "${req.ref.scope}:${req.ref.name}" was not found`,
      );
    }

    const decision = this.authz.canBindCredential(caller, meta, meta.domain);
    if (!decision.allowed) {
      if (decision.reason === 'forbidden') {
        throw new EntityForbiddenError(
          `Operation on Credential "${req.ref.name}" is forbidden`,
        );
      }
      throw new CredentialNotFoundError(
        `Credential "${req.ref.name}" was not found`,
      );
    }

    if (meta.domain !== req.expectedDomain) {
      throw new CredentialBindingError(
        'domain_mismatch',
        `Credential "${req.ref.name}" has domain "${meta.domain}", expected "${req.expectedDomain}"`,
      );
    }

    if (
      meta.host !== null &&
      req.expectedHost &&
      meta.host !== req.expectedHost
    ) {
      throw new CredentialBindingError(
        'host_mismatch',
        `Credential "${req.ref.name}" is scoped to host "${meta.host}" and cannot be used for "${req.expectedHost}"`,
      );
    }
    return meta;
  }
}

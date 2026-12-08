import { Inject, Injectable } from '@nestjs/common';
import {
  AUTHORIZATION_POLICY,
  type CallerIdentity,
  HttpAuthzMapper,
  type IAuthorizationPolicy,
} from '../auth/index.js';
import { AppError } from '../common/errors/app.error.js';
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
  CredentialUnavailableError,
  SecretPayloadInvalidError,
} from './credentials.errors.js';
import { CREDENTIAL_REPOSITORY, SECRET_STORE } from './credentials.tokens.js';
import type {
  CreateGrantProviderInput,
  CredentialDomain,
  CredentialScope,
  ExecutionGrantBindingRecord,
  ExecutionGrantSummary,
  ResolvedSecrets,
  StoredCredentialMetadata,
} from './credentials.types.js';
import type { ICredentialBroker } from './interfaces/credential-broker.interface.js';
import type {
  ICredentialRepository,
  ICredentialTx,
} from './interfaces/credential-repository.interface.js';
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
export default class CredentialBrokerService implements ICredentialBroker {
  constructor(
    @Inject(CREDENTIAL_REPOSITORY)
    private readonly repo: ICredentialRepository,
    @Inject(SECRET_STORE) private readonly secretStore: ISecretStore,
    @Inject(AUTHORIZATION_POLICY)
    private readonly authz: IAuthorizationPolicy,
    private readonly authzMapper: HttpAuthzMapper,
    @Inject(CLOCK_TOKEN) private readonly clock: IClock,
  ) {}

  async validateComputeProviderCredential(
    scope: CredentialScope,
    credentialMetadataId: string,
  ): Promise<void> {
    const meta = await this.repo.findMetadataById(null, credentialMetadataId);
    if (!meta || meta.deletingAt !== null) {
      throw new AppError(
        'bad_request',
        'Referenced compute-provider credential does not exist or is being deleted',
      );
    }
    if (meta.ownerType !== scope.ownerType || meta.ownerId !== scope.ownerId) {
      throw new AppError(
        'bad_request',
        'Referenced compute-provider credential is not accessible in this scope',
      );
    }
    if (meta.domain !== 'compute_provider') {
      throw new AppError(
        'bad_request',
        `Credential "${meta.name}" has domain "${meta.domain}", expected "compute_provider"`,
      );
    }
  }

  async resolveConfiguredCredentialId(
    scope: CredentialScope,
    credentialName: string,
  ): Promise<string> {
    const meta = await this.repo.findActiveByName(
      null,
      scope.ownerType,
      scope.ownerId,
      credentialName,
    );
    if (!meta) {
      throw new Error(
        `Configured credential "${credentialName}" was not found in scope "${scope.ownerType}"`,
      );
    }
    return meta.id;
  }

  async createGrant(
    executionId: string,
    caller: CallerIdentity,
    config: NormalizedDtConfig,
    provider: CreateGrantProviderInput,
  ): Promise<ExecutionGrantSummary> {
    const requests = collectConfigCredentialRequests(config);
    const bindings: ExecutionGrantBindingRecord[] = [];
    const uniqueCredIds = new Set<string>();

    await this.repo.withTransaction(async (tx) => {
      if (provider.credentialMetadataId) {
        const provCred = await this.repo.findMetadataById(
          tx,
          provider.credentialMetadataId,
        );
        if (
          !provCred ||
          provCred.domain !== 'compute_provider' ||
          provCred.ownerType !== provider.ownerType ||
          provCred.ownerId !== provider.ownerId
        ) {
          throw new AppError(
            'conflict',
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
        const meta = await this.resolveUserRequest(tx, caller, req);
        uniqueCredIds.add(meta.id);
        bindings.push({
          executionId,
          bindingKey: req.bindingKey,
          credentialMetadataId: meta.id,
          domain: req.expectedDomain,
        });
      }

      const ids = [...uniqueCredIds];
      const locked = await this.repo.lockActiveForShareOrdered(tx, ids);
      if (locked.length !== ids.length) {
        throw new AppError(
          'conflict',
          'A referenced credential is being deleted and cannot be bound',
        );
      }

      await this.repo.insertGrant(tx, executionId, this.clock.now(), bindings);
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

    const grant = await this.repo.findGrant(null, executionId);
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
      const meta = await this.repo.findMetadataById(
        null,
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
    await this.repo.revokeGrant(null, executionId, this.clock.now());
  }

  private async resolveUserRequest(
    tx: ICredentialTx,
    caller: CallerIdentity,
    req: RequiredCredentialRequest,
  ): Promise<StoredCredentialMetadata> {
    const ownerId = req.ref.scope === 'user' ? caller.sub : null;
    const meta = await this.repo.findActiveByName(
      tx,
      req.ref.scope,
      ownerId,
      req.ref.name,
    );
    if (!meta) {
      throw new AppError(
        'bad_request',
        `Referenced credential "${req.ref.scope}:${req.ref.name}" was not found`,
      );
    }

    this.authzMapper.assertAllowed(
      this.authz.canBindCredential(caller, meta, meta.domain),
      `Credential "${req.ref.name}"`,
    );

    if (meta.domain !== req.expectedDomain) {
      throw new AppError(
        'bad_request',
        `Credential "${req.ref.name}" has domain "${meta.domain}", expected "${req.expectedDomain}"`,
      );
    }

    if (
      meta.host !== null &&
      req.expectedHost &&
      meta.host !== req.expectedHost
    ) {
      throw new AppError(
        'bad_request',
        `Credential "${req.ref.name}" is scoped to host "${meta.host}" and cannot be used for "${req.expectedHost}"`,
      );
    }
    return meta;
  }
}

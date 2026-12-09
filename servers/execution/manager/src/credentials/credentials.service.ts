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
  normalizeHost,
  normalizeRegistryHost,
} from '../common/utils/host-normalizer.js';
import { generateUuidV7 } from '../common/utils/uuidv7.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import {
  COMPUTE_PROVIDER_CREDENTIAL_CHECK,
  CREDENTIAL_READ_REPOSITORY,
  CREDENTIAL_UNIT_OF_WORK,
  SECRET_STORE,
} from './credentials.tokens.js';
import {
  type CredentialDomain,
  type CredentialMetadata,
  type DeleteCredentialResult,
  type SecretPayload,
  toPublicCredentialMetadata,
} from './credentials.types.js';
import type { ICredentialConfigSync } from './interfaces/credential-config-sync.interface.js';
import type {
  CredentialListScope,
  ICredentialReadRepository,
} from './interfaces/credential-read-repository.interface.js';
import type { ICredentialUnitOfWork } from './interfaces/credential-unit-of-work.interface.js';
import type { IComputeProviderCredentialCheck } from './interfaces/external-checks.interface.js';
import type { ISecretStore } from './interfaces/secret-store.interface.js';
import { loadPlatformCredentialsFile } from './platform-credentials.loader.js';

export interface EnrollCredentialInput {
  readonly name: string;
  readonly domain: CredentialDomain;
  readonly host?: string;
  readonly payload: SecretPayload;
}

const HOST_REQUIRED_DOMAINS = new Set<CredentialDomain>([
  'container_registry',
  'asset_store',
]);

@Injectable()
export default class CredentialsService implements ICredentialConfigSync {
  constructor(
    @Inject(CREDENTIAL_READ_REPOSITORY)
    private readonly readRepo: ICredentialReadRepository,
    @Inject(CREDENTIAL_UNIT_OF_WORK)
    private readonly uow: ICredentialUnitOfWork,
    @Inject(SECRET_STORE) private readonly secretStore: ISecretStore,
    @Inject(AUTHORIZATION_POLICY)
    private readonly authz: IAuthorizationPolicy,
    private readonly authzMapper: HttpAuthzMapper,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
    @Inject(CLOCK_TOKEN) private readonly clock: IClock,
    @Inject(COMPUTE_PROVIDER_CREDENTIAL_CHECK)
    private readonly providerCheck: IComputeProviderCredentialCheck,
  ) {}

  async syncConfiguredCredentials(): Promise<readonly string[]> {
    const entries = loadPlatformCredentialsFile(
      this.config.getCredentials().file,
    );
    const now = this.clock.now();
    const result = await this.uow.run(({ credentials }) =>
      credentials.syncConfigured(entries, now),
    );
    return result.removedComputeProviderIds;
  }

  async enroll(
    caller: CallerIdentity,
    input: EnrollCredentialInput,
  ): Promise<CredentialMetadata> {
    if (!this.secretStore.createManaged) {
      throw new AppError(
        'not_implemented',
        'Configured secret store is read-only and does not support enrolment',
      );
    }
    const normalizedHost = this.resolveHost(input.domain, input.host);
    const existing = await this.readRepo.findActiveByName(
      'user',
      caller.sub,
      input.name,
    );
    if (existing) {
      throw new AppError(
        'conflict',
        `Credential "${input.name}" already exists`,
      );
    }

    const now = this.clock.now();
    const credentialId = generateUuidV7(now.getTime());
    const written = await this.secretStore.createManaged(
      credentialId,
      input.payload,
    );

    try {
      const stored = await this.uow.run(({ credentials }) =>
        credentials.create({
          id: credentialId,
          name: input.name,
          ownerType: 'user',
          ownerId: caller.sub,
          domain: input.domain,
          payloadKind: input.payload.kind,
          host: normalizedHost,
          secretRef: written.secretRef,
          secretVersion: written.version ?? null,
          managedBy: 'api',
          createdAt: now,
        }),
      );
      return toPublicCredentialMetadata(stored);
    } catch (error: unknown) {
      if (this.secretStore.deleteManaged) {
        await this.secretStore.deleteManaged(written.secretRef).catch(() => {});
      }
      throw error;
    }
  }

  async list(
    caller: CallerIdentity,
    scope: CredentialListScope,
  ): Promise<CredentialMetadata[]> {
    const filter = this.authz.readableCredentialFilter(caller);
    const rows = await this.readRepo.listActive(filter, scope);
    return rows.map(toPublicCredentialMetadata);
  }

  async getById(
    caller: CallerIdentity,
    id: string,
  ): Promise<CredentialMetadata> {
    const row = await this.readRepo.findById(id);
    if (!row) {
      throw new AppError('not_found', 'Credential was not found');
    }
    this.authzMapper.assertAllowed(
      this.authz.canViewCredential(caller, row),
      'Credential',
    );
    return toPublicCredentialMetadata(row);
  }

  async rotate(
    caller: CallerIdentity,
    id: string,
    payload: SecretPayload,
  ): Promise<CredentialMetadata> {
    const existing = await this.readRepo.findById(id);
    if (!existing) {
      throw new AppError('not_found', 'Credential was not found');
    }
    this.authzMapper.assertAllowed(
      this.authz.canMutateCredential(caller, existing),
      'Credential',
    );
    if (existing.managedBy === 'config') {
      throw new AppError(
        'forbidden',
        'Platform-configured credentials cannot be modified via REST',
      );
    }
    if (existing.deletingAt !== null) {
      throw new AppError('conflict', 'Credential deletion is in progress');
    }
    if (payload.kind !== existing.payloadKind) {
      throw new AppError(
        'unprocessable_entity',
        `Payload kind "${payload.kind}" does not match existing kind "${existing.payloadKind}"`,
      );
    }
    if (!this.secretStore.rotateManaged) {
      throw new AppError(
        'not_implemented',
        'Configured secret store does not support secret rotation',
      );
    }

    const rotated = await this.secretStore.rotateManaged(
      existing.secretRef,
      payload,
    );
    const updated = await this.uow.run(({ credentials }) =>
      credentials.updateRotation(
        existing.id,
        rotated.version ?? null,
        this.clock.now(),
      ),
    );
    return toPublicCredentialMetadata(updated);
  }

  async delete(
    caller: CallerIdentity,
    id: string,
  ): Promise<DeleteCredentialResult> {
    const existing = await this.readRepo.findById(id);
    if (!existing) {
      throw new AppError('not_found', 'Credential was not found');
    }
    this.authzMapper.assertAllowed(
      this.authz.canMutateCredential(caller, existing),
      'Credential',
    );
    if (existing.managedBy === 'config') {
      throw new AppError(
        'forbidden',
        'Platform-configured credentials cannot be deleted via REST',
      );
    }

    const ttlSec = this.config.getCredentials().deleteMarkerTtlSec;
    const expectedDeletingAt = await this.uow.run(
      async ({ credentials, grants }) => {
        const reservation = await credentials.acquireDeletionReservation(
          id,
          ttlSec,
        );
        if (reservation.status === 'not_found') {
          throw new AppError('not_found', 'Credential was not found');
        }
        if (reservation.status === 'already_deleting') {
          throw new AppError(
            'conflict',
            'Credential deletion is already in progress',
          );
        }
        const activeGrants = await grants.countActiveBindings(id);
        if (activeGrants > 0) {
          throw new AppError(
            'conflict',
            'Credential is referenced by an active execution or an ended execution with unreleased resources',
          );
        }
        return reservation.marker;
      },
    );

    let isReferencedByProvider: boolean;
    try {
      isReferencedByProvider =
        await this.providerCheck.isCredentialReferenced(id);
    } catch (error: unknown) {
      await this.releaseDeletionReservation(id, expectedDeletingAt).catch(
        () => {},
      );
      throw error;
    }

    const deletedAt = this.clock.now();
    if (isReferencedByProvider) {
      await this.releaseDeletionReservation(id, expectedDeletingAt);
      throw new AppError(
        'conflict',
        'Credential is referenced by a registered compute provider',
      );
    }

    await this.uow.run(async ({ credentials, purgeOutbox }) => {
      const deleted = await credentials.softDelete(
        id,
        expectedDeletingAt,
        deletedAt,
      );
      if (!deleted) {
        throw new AppError(
          'conflict',
          'Credential deletion lock expired before completion',
        );
      }
      await purgeOutbox.schedulePurge(id);
    });

    return {
      id,
      deletedAt: deletedAt.toISOString(),
      purgeState: 'queued',
    };
  }

  async purgeDeletedSecret(credentialMetadataId: string): Promise<void> {
    const existing = await this.readRepo.findPurgeTarget(credentialMetadataId);
    if (!existing || existing.purgedAt !== null) return;
    if (this.secretStore.deleteManaged) {
      await this.secretStore.deleteManaged(existing.secretRef);
    }
    await this.uow.run(({ credentials }) =>
      credentials.markPurged(credentialMetadataId, this.clock.now()),
    );
  }

  private releaseDeletionReservation(
    id: string,
    expectedMarker: Date,
  ): Promise<boolean> {
    return this.uow.run(({ credentials }) =>
      credentials.clearDeletionReservation(id, expectedMarker),
    );
  }

  private resolveHost(
    domain: CredentialDomain,
    rawHost: string | undefined,
  ): string | null {
    if (HOST_REQUIRED_DOMAINS.has(domain) && !rawHost?.trim()) {
      throw new AppError(
        'bad_request',
        `Host is required for domain "${domain}"`,
      );
    }
    if (!rawHost?.trim()) return null;
    if (domain === 'container_registry') {
      return normalizeRegistryHost(`${rawHost.trim()}/_`);
    }
    return normalizeHost(rawHost, 'https:');
  }
}

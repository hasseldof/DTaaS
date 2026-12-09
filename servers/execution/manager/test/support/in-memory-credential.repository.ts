import type { OwnerType, ReadScopeFilter } from '../../src/auth/index.js';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import {
  type ConfiguredCredentialEntry,
  CredentialAlreadyExistsError,
  type CredentialListScope,
  CredentialNotFoundError,
  type CredentialPurgeTarget,
  type DeletionReservationResult,
  type ExecutionGrantBindingRecord,
  type ExecutionGrantRecord,
  type ICredentialPurgeOutbox,
  type ICredentialReadRepository,
  type ICredentialTransaction,
  type ICredentialUnitOfWork,
  type IExecutionGrantReadRepository,
  type InsertCredentialMetadataInput,
  type StoredCredentialMetadata,
  type SyncConfiguredResult,
} from '../../src/credentials/index.js';
import type {
  ICredentialTxRepository,
  IExecutionGrantTxRepository,
} from '../../src/credentials/interfaces/credential-unit-of-work.interface.js';
import type InMemoryCredentialPurgeQueue from './in-memory-credential-purge.queue.js';

interface InternalMetadata extends StoredCredentialMetadata {
  secretRef: string;
  secretVersion: number | null;
  rotatedAt: string | null;
  deletingAt: string | null;
  deletedAt: string | null;
  purgedAt: string | null;
}

export class InMemoryExecutionGrantRepository
  implements IExecutionGrantReadRepository, IExecutionGrantTxRepository
{
  private readonly grants = new Map<string, ExecutionGrantRecord>();

  snapshot(): Map<string, ExecutionGrantRecord> {
    return new Map(
      [...this.grants.entries()].map(([k, v]) => [
        k,
        { ...v, bindings: [...v.bindings] },
      ]),
    );
  }

  restore(snap: Map<string, ExecutionGrantRecord>): void {
    this.grants.clear();
    for (const [k, v] of snap) {
      this.grants.set(k, v);
    }
  }

  async create(
    executionId: string,
    createdAt: Date,
    bindings: readonly ExecutionGrantBindingRecord[],
  ): Promise<void> {
    this.grants.set(executionId, {
      executionId,
      createdAt: createdAt.toISOString(),
      revokedAt: null,
      bindings: [...bindings],
    });
  }

  async findByExecutionId(
    executionId: string,
  ): Promise<ExecutionGrantRecord | undefined> {
    const grant = this.grants.get(executionId);
    return grant ? { ...grant, bindings: [...grant.bindings] } : undefined;
  }

  async revoke(executionId: string, revokedAt: Date): Promise<void> {
    const grant = this.grants.get(executionId);
    if (grant && grant.revokedAt === null) {
      this.grants.set(executionId, {
        ...grant,
        revokedAt: revokedAt.toISOString(),
      });
    }
  }

  async countActiveBindings(credentialId: string): Promise<number> {
    let count = 0;
    for (const grant of this.grants.values()) {
      if (grant.revokedAt !== null) continue;
      count += grant.bindings.filter(
        (b) => b.credentialMetadataId === credentialId,
      ).length;
    }
    return count;
  }

  async findOrphanedIds(olderThan: Date): Promise<string[]> {
    const cutoffMs = olderThan.getTime();
    return [...this.grants.values()]
      .filter(
        (g) => g.revokedAt === null && Date.parse(g.createdAt) <= cutoffMs,
      )
      .map((g) => g.executionId);
  }
}

export default class InMemoryCredentialRepository
  implements ICredentialReadRepository, ICredentialTxRepository
{
  private readonly credentials = new Map<string, InternalMetadata>();
  private clockMs = () => Date.now();

  setNowProvider(fn: () => number): void {
    this.clockMs = fn;
  }

  snapshot(): Map<string, InternalMetadata> {
    return new Map(
      [...this.credentials.entries()].map(([k, v]) => [k, { ...v }]),
    );
  }

  restore(snap: Map<string, InternalMetadata>): void {
    this.credentials.clear();
    for (const [k, v] of snap) {
      this.credentials.set(k, v);
    }
  }

  getRawStored(id: string): StoredCredentialMetadata | undefined {
    const row = this.credentials.get(id);
    return row ? { ...row } : undefined;
  }

  async findById(id: string): Promise<StoredCredentialMetadata | undefined> {
    const row = this.credentials.get(id);
    if (!row || row.deletedAt !== null) return undefined;
    return { ...row };
  }

  async findActiveByName(
    ownerType: OwnerType,
    ownerId: string | null,
    name: string,
  ): Promise<StoredCredentialMetadata | undefined> {
    for (const row of this.credentials.values()) {
      if (
        row.deletedAt === null &&
        row.ownerType === ownerType &&
        row.ownerId === ownerId &&
        row.name === name
      ) {
        return { ...row };
      }
    }
    return undefined;
  }

  async listActive(
    filter: ReadScopeFilter,
    scope: CredentialListScope,
  ): Promise<StoredCredentialMetadata[]> {
    return [...this.credentials.values()]
      .filter((row) => {
        if (row.deletedAt !== null) return false;
        const isUser =
          row.ownerType === 'user' && row.ownerId === filter.userId;
        const isPlatform =
          filter.includePlatform &&
          row.ownerType === 'platform' &&
          row.domain !== 'compute_provider';
        if (scope === 'me') return isUser;
        if (scope === 'platform') return isPlatform;
        return isUser || isPlatform;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((row) => ({ ...row }));
  }

  async create(
    entry: InsertCredentialMetadataInput,
  ): Promise<StoredCredentialMetadata> {
    const dup = await this.findActiveByName(
      entry.ownerType,
      entry.ownerId,
      entry.name,
    );
    if (dup) {
      throw new CredentialAlreadyExistsError(entry.name);
    }
    const stored: InternalMetadata = {
      id: entry.id,
      name: entry.name,
      ownerType: entry.ownerType,
      ownerId: entry.ownerId,
      domain: entry.domain,
      payloadKind: entry.payloadKind,
      host: entry.host,
      secretRef: entry.secretRef,
      secretVersion: entry.secretVersion,
      managedBy: entry.managedBy,
      createdAt: entry.createdAt.toISOString(),
      rotatedAt: null,
      deletingAt: null,
      deletedAt: null,
      purgedAt: null,
    };
    this.credentials.set(stored.id, stored);
    return { ...stored };
  }

  async syncConfigured(
    entries: readonly ConfiguredCredentialEntry[],
    now: Date,
  ): Promise<SyncConfiguredResult> {
    const names = new Set(entries.map((e) => e.name));
    for (const entry of entries) {
      const existing = await this.findActiveByName(
        'platform',
        null,
        entry.name,
      );
      if (existing) {
        const current = this.credentials.get(existing.id)!;
        this.credentials.set(existing.id, {
          ...current,
          domain: entry.domain,
          payloadKind: entry.payloadKind,
          host: entry.host,
          secretRef: entry.secretRef,
          managedBy: 'config',
          rotatedAt: now.toISOString(),
        });
      } else {
        await this.create({
          id: generateUuidV7(now.getTime()),
          name: entry.name,
          ownerType: 'platform',
          ownerId: null,
          domain: entry.domain,
          payloadKind: entry.payloadKind,
          host: entry.host,
          secretRef: entry.secretRef,
          secretVersion: null,
          managedBy: 'config',
          createdAt: now,
        });
      }
    }

    const removedComputeProviderIds: string[] = [];
    for (const [id, row] of this.credentials) {
      if (
        row.ownerType === 'platform' &&
        row.managedBy === 'config' &&
        row.deletedAt === null &&
        !names.has(row.name)
      ) {
        this.credentials.set(id, {
          ...row,
          deletedAt: now.toISOString(),
          deletingAt: null,
        });
        if (row.domain === 'compute_provider') {
          removedComputeProviderIds.push(id);
        }
      }
    }
    return { removedComputeProviderIds };
  }

  async updateRotation(
    id: string,
    version: number | null,
    rotatedAt: Date,
  ): Promise<StoredCredentialMetadata> {
    const row = this.credentials.get(id);
    if (!row || row.deletedAt !== null) {
      throw new CredentialNotFoundError();
    }
    const updated: InternalMetadata = {
      ...row,
      secretVersion: version,
      rotatedAt: rotatedAt.toISOString(),
    };
    this.credentials.set(id, updated);
    return { ...updated };
  }

  async acquireDeletionReservation(
    id: string,
    ttlSec: number,
  ): Promise<DeletionReservationResult> {
    const row = this.credentials.get(id);
    if (!row || row.deletedAt !== null) {
      return { status: 'not_found' };
    }
    const nowMs = this.clockMs();
    if (row.deletingAt !== null) {
      const existingMs = Date.parse(row.deletingAt);
      if (nowMs - existingMs < ttlSec * 1000) {
        return { status: 'already_deleting' };
      }
    }
    const marker = new Date(nowMs);
    this.credentials.set(id, { ...row, deletingAt: marker.toISOString() });
    return { status: 'reserved', marker };
  }

  async clearDeletionReservation(
    id: string,
    expectedMarker: Date,
  ): Promise<boolean> {
    const row = this.credentials.get(id);
    if (!row || row.deletingAt !== expectedMarker.toISOString()) {
      return false;
    }
    this.credentials.set(id, { ...row, deletingAt: null });
    return true;
  }

  async softDelete(
    id: string,
    expectedMarker: Date,
    deletedAt: Date,
  ): Promise<boolean> {
    const row = this.credentials.get(id);
    if (
      !row ||
      row.deletedAt !== null ||
      row.deletingAt !== expectedMarker.toISOString()
    ) {
      return false;
    }
    this.credentials.set(id, {
      ...row,
      deletedAt: deletedAt.toISOString(),
      deletingAt: null,
    });
    return true;
  }

  async findPurgeTarget(
    id: string,
  ): Promise<CredentialPurgeTarget | undefined> {
    const row = this.credentials.get(id);
    if (!row) return undefined;
    return { secretRef: row.secretRef, purgedAt: row.purgedAt };
  }

  async markPurged(id: string, purgedAt: Date): Promise<void> {
    const row = this.credentials.get(id);
    if (row) {
      this.credentials.set(id, { ...row, purgedAt: purgedAt.toISOString() });
    }
  }

  async ensureActiveForBinding(ids: readonly string[]): Promise<boolean> {
    const uniqueIds = [...new Set(ids)];
    return uniqueIds.every((id) => {
      const row = this.credentials.get(id);
      return (
        row !== undefined && row.deletedAt === null && row.deletingAt === null
      );
    });
  }
}

export class InMemoryCredentialUnitOfWork implements ICredentialUnitOfWork {
  constructor(
    private readonly credentials: InMemoryCredentialRepository,
    private readonly grants: InMemoryExecutionGrantRepository,
    private readonly purgeOutbox?:
      InMemoryCredentialPurgeQueue | ICredentialPurgeOutbox,
  ) {}

  async run<T>(work: (tx: ICredentialTransaction) => Promise<T>): Promise<T> {
    const credSnap = this.credentials.snapshot();
    const grantSnap = this.grants.snapshot();
    const purgeSnap =
      this.purgeOutbox && 'snapshot' in this.purgeOutbox
        ? this.purgeOutbox.snapshot()
        : undefined;

    try {
      return await work({
        credentials: this.credentials,
        grants: this.grants,
        purgeOutbox: this.purgeOutbox ?? {
          schedulePurge: async () => undefined,
        },
      });
    } catch (error: unknown) {
      this.credentials.restore(credSnap);
      this.grants.restore(grantSnap);
      if (purgeSnap && this.purgeOutbox && 'restore' in this.purgeOutbox) {
        this.purgeOutbox.restore(purgeSnap);
      }
      throw error;
    }
  }
}

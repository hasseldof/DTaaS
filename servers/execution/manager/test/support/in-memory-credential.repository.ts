import type { OwnerType, ReadScopeFilter } from '../../src/auth/index.js';
import { AppError } from '../../src/common/errors/app.error.js';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import type {
  ConfiguredCredentialEntry,
  CredentialListScope,
  CredentialPurgeTarget,
  ExecutionGrantBindingRecord,
  ExecutionGrantRecord,
  ICredentialRepository,
  ICredentialTx,
  InsertCredentialMetadataInput,
  StoredCredentialMetadata,
  SyncConfiguredResult,
} from '../../src/credentials/index.js';

interface InternalMetadata extends StoredCredentialMetadata {
  secretRef: string;
  secretVersion: number | null;
  rotatedAt: string | null;
  deletingAt: string | null;
  deletedAt: string | null;
  purgedAt: string | null;
}

export default class InMemoryCredentialRepository implements ICredentialRepository {
  private readonly credentials = new Map<string, InternalMetadata>();
  private readonly grants = new Map<string, ExecutionGrantRecord>();
  private clockMs = () => Date.now();

  setNowProvider(fn: () => number): void {
    this.clockMs = fn;
  }

  getRawStored(id: string): StoredCredentialMetadata | undefined {
    const row = this.credentials.get(id);
    return row ? { ...row } : undefined;
  }

  async withTransaction<T>(fn: (tx: ICredentialTx) => Promise<T>): Promise<T> {
    const tx: ICredentialTx = {
      query: async () => ({ rows: [], rowCount: 0 }),
      executeSql: async () => ({ rows: [] }),
    };
    return fn(tx);
  }

  async findMetadataById(
    _tx: ICredentialTx | null,
    id: string,
  ): Promise<StoredCredentialMetadata | undefined> {
    const row = this.credentials.get(id);
    if (!row || row.deletedAt !== null) return undefined;
    return { ...row };
  }

  async findActiveByName(
    _tx: ICredentialTx | null,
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

  async insertMetadata(
    _tx: ICredentialTx,
    entry: InsertCredentialMetadataInput,
  ): Promise<StoredCredentialMetadata> {
    const dup = await this.findActiveByName(
      null,
      entry.ownerType,
      entry.ownerId,
      entry.name,
    );
    if (dup) {
      throw new AppError(
        'conflict',
        `Credential "${entry.name}" already exists in this scope`,
      );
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
    tx: ICredentialTx,
    entries: readonly ConfiguredCredentialEntry[],
    now: Date,
  ): Promise<SyncConfiguredResult> {
    const names = new Set(entries.map((e) => e.name));
    for (const entry of entries) {
      const existing = await this.findActiveByName(
        tx,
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
        await this.insertMetadata(tx, {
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
    _tx: ICredentialTx | null,
    id: string,
    version: number | null,
    rotatedAt: Date,
  ): Promise<StoredCredentialMetadata> {
    const row = this.credentials.get(id);
    if (!row || row.deletedAt !== null) {
      throw new AppError('not_found', 'Credential was not found');
    }
    const updated: InternalMetadata = {
      ...row,
      secretVersion: version,
      rotatedAt: rotatedAt.toISOString(),
    };
    this.credentials.set(id, updated);
    return { ...updated };
  }

  async markDeleting(
    _tx: ICredentialTx,
    id: string,
    ttlSec: number,
  ): Promise<Date | null> {
    const row = this.credentials.get(id);
    if (!row || row.deletedAt !== null) return null;
    const nowMs = this.clockMs();
    if (row.deletingAt !== null) {
      const existingMs = Date.parse(row.deletingAt);
      if (nowMs - existingMs < ttlSec * 1000) {
        return null;
      }
    }
    const marker = new Date(nowMs);
    this.credentials.set(id, { ...row, deletingAt: marker.toISOString() });
    return marker;
  }

  async clearDeleting(
    _tx: ICredentialTx,
    id: string,
    expectedDeletingAt: Date,
  ): Promise<boolean> {
    const row = this.credentials.get(id);
    if (!row || row.deletingAt !== expectedDeletingAt.toISOString()) {
      return false;
    }
    this.credentials.set(id, { ...row, deletingAt: null });
    return true;
  }

  async softDelete(
    _tx: ICredentialTx,
    id: string,
    expectedDeletingAt: Date,
    deletedAt: Date,
  ): Promise<boolean> {
    const row = this.credentials.get(id);
    if (
      !row ||
      row.deletedAt !== null ||
      row.deletingAt !== expectedDeletingAt.toISOString()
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

  async lockActiveForShareOrdered(
    _tx: ICredentialTx,
    ids: readonly string[],
  ): Promise<StoredCredentialMetadata[]> {
    return ids
      .map((id) => this.credentials.get(id))
      .filter(
        (row): row is InternalMetadata =>
          row !== undefined &&
          row.deletedAt === null &&
          row.deletingAt === null,
      )
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((row) => ({ ...row }));
  }

  async insertGrant(
    _tx: ICredentialTx,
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

  async findGrant(
    _tx: ICredentialTx | null,
    executionId: string,
  ): Promise<ExecutionGrantRecord | undefined> {
    const grant = this.grants.get(executionId);
    return grant ? { ...grant, bindings: [...grant.bindings] } : undefined;
  }

  async revokeGrant(
    _tx: ICredentialTx | null,
    executionId: string,
    revokedAt: Date,
  ): Promise<void> {
    const grant = this.grants.get(executionId);
    if (grant && grant.revokedAt === null) {
      this.grants.set(executionId, {
        ...grant,
        revokedAt: revokedAt.toISOString(),
      });
    }
  }

  async countActiveBindings(
    _tx: ICredentialTx,
    credentialId: string,
  ): Promise<number> {
    let count = 0;
    for (const grant of this.grants.values()) {
      if (grant.revokedAt !== null) continue;
      count += grant.bindings.filter(
        (b) => b.credentialMetadataId === credentialId,
      ).length;
    }
    return count;
  }

  async findOrphanedGrantIds(olderThan: Date): Promise<string[]> {
    const cutoffMs = olderThan.getTime();
    return [...this.grants.values()]
      .filter(
        (g) => g.revokedAt === null && Date.parse(g.createdAt) <= cutoffMs,
      )
      .map((g) => g.executionId);
  }
}

import type { OwnerType, ReadScopeFilter } from '../../src/auth/index.js';
import { AppError } from '../../src/common/errors/app.error.js';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import type {
  ComputeProviderPatch,
  ComputeProviderRecord,
  IComputeProviderRepository,
  InsertComputeProviderInput,
  ProviderListScope,
  SyncComputeProviderInput,
} from '../../src/provider-registry/index.js';

export default class InMemoryComputeProviderRepository implements IComputeProviderRepository {
  private readonly providers = new Map<string, ComputeProviderRecord>();
  private clockMs = () => Date.now();

  setNowProvider(fn: () => number): void {
    this.clockMs = fn;
  }

  async findById(id: string): Promise<ComputeProviderRecord | undefined> {
    const found = this.providers.get(id);
    return found ? { ...found } : undefined;
  }

  async findByName(
    ownerType: OwnerType,
    ownerId: string | null,
    name: string,
  ): Promise<ComputeProviderRecord | undefined> {
    for (const item of this.providers.values()) {
      if (
        item.ownerType === ownerType &&
        item.ownerId === ownerId &&
        item.name === name
      ) {
        return { ...item };
      }
    }
    return undefined;
  }

  async list(
    filter: ReadScopeFilter,
    scope: ProviderListScope,
  ): Promise<ComputeProviderRecord[]> {
    return [...this.providers.values()]
      .filter((item) => {
        const isUser =
          item.ownerType === 'user' && item.ownerId === filter.userId;
        const isPlatform =
          filter.includePlatform && item.ownerType === 'platform';
        if (scope === 'me') return isUser;
        if (scope === 'platform') return isPlatform;
        return isUser || isPlatform;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((item) => ({ ...item }));
  }

  async listConfigured(): Promise<ComputeProviderRecord[]> {
    return [...this.providers.values()]
      .filter(
        (item) => item.ownerType === 'platform' && item.managedBy === 'config',
      )
      .map((item) => ({ ...item }));
  }

  async existsByCredentialId(credentialMetadataId: string): Promise<boolean> {
    for (const item of this.providers.values()) {
      if (item.credentialMetadataId === credentialMetadataId) {
        return true;
      }
    }
    return false;
  }

  async insert(
    entry: InsertComputeProviderInput,
  ): Promise<ComputeProviderRecord> {
    const dup = await this.findByName(
      entry.ownerType,
      entry.ownerId,
      entry.name,
    );
    if (dup) {
      throw new AppError(
        'conflict',
        `Compute provider "${entry.name}" already exists in this scope`,
      );
    }
    const record: ComputeProviderRecord = {
      id: entry.id,
      name: entry.name,
      displayName: entry.displayName,
      ownerType: entry.ownerType,
      ownerId: entry.ownerId,
      providerKind: entry.providerKind,
      os: entry.os,
      arch: entry.arch,
      isContinuousSupported: entry.isContinuousSupported,
      maxJobDurationSec: entry.maxJobDurationSec,
      priority: entry.priority,
      capabilities: entry.capabilities,
      config: entry.config,
      credentialMetadataId: entry.credentialMetadataId,
      managedBy: entry.managedBy,
      status: entry.status,
      deletingAt: null,
      createdAt: entry.createdAt.toISOString(),
      updatedAt: entry.updatedAt.toISOString(),
    };
    this.providers.set(record.id, record);
    return { ...record };
  }

  async syncConfigured(
    entries: readonly SyncComputeProviderInput[],
    now: Date,
    protectedIds: readonly string[] = [],
  ): Promise<void> {
    const names = new Set(entries.map((e) => e.name));
    const protectedSet = new Set(protectedIds);
    for (const entry of entries) {
      const existing = await this.findByName('platform', null, entry.name);
      if (existing) {
        this.providers.set(existing.id, {
          ...existing,
          displayName: entry.displayName,
          providerKind: entry.providerKind,
          os: entry.os,
          arch: entry.arch,
          isContinuousSupported: entry.isContinuousSupported,
          maxJobDurationSec: entry.maxJobDurationSec,
          priority: entry.priority,
          capabilities: entry.capabilities,
          config: entry.config,
          credentialMetadataId: entry.credentialMetadataId,
          managedBy: 'config',
          status: 'ready',
          updatedAt: now.toISOString(),
        });
      } else {
        await this.insert({
          id: generateUuidV7(now.getTime()),
          name: entry.name,
          displayName: entry.displayName,
          ownerType: 'platform',
          ownerId: null,
          providerKind: entry.providerKind,
          os: entry.os,
          arch: entry.arch,
          isContinuousSupported: entry.isContinuousSupported,
          maxJobDurationSec: entry.maxJobDurationSec,
          priority: entry.priority,
          capabilities: entry.capabilities,
          config: entry.config,
          credentialMetadataId: entry.credentialMetadataId,
          managedBy: 'config',
          status: 'ready',
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    for (const [id, item] of this.providers) {
      if (
        item.ownerType === 'platform' &&
        item.managedBy === 'config' &&
        !names.has(item.name)
      ) {
        if (protectedSet.has(id)) {
          this.providers.set(id, {
            ...item,
            status: 'disabled',
            updatedAt: now.toISOString(),
          });
        } else {
          this.providers.delete(id);
        }
      }
    }
  }

  async update(
    id: string,
    patch: ComputeProviderPatch,
    updatedAt: Date,
  ): Promise<ComputeProviderRecord> {
    const current = this.providers.get(id);
    if (!current) {
      throw new AppError('not_found', 'Compute provider was not found');
    }
    const updated: ComputeProviderRecord = {
      ...current,
      displayName: patch.displayName ?? current.displayName,
      os: patch.os ?? current.os,
      arch: patch.arch ?? current.arch,
      isContinuousSupported:
        patch.isContinuousSupported ?? current.isContinuousSupported,
      maxJobDurationSec: patch.maxJobDurationSec ?? current.maxJobDurationSec,
      priority: patch.priority ?? current.priority,
      capabilities: patch.capabilities ?? current.capabilities,
      config: patch.config ?? current.config,
      credentialMetadataId:
        patch.credentialMetadataId === undefined
          ? current.credentialMetadataId
          : patch.credentialMetadataId,
      status: patch.status ?? current.status,
      updatedAt: updatedAt.toISOString(),
    };
    this.providers.set(id, updated);
    return { ...updated };
  }

  async markDeleting(id: string, ttlSec: number): Promise<Date | null> {
    const current = this.providers.get(id);
    if (!current) return null;
    const nowMs = this.clockMs();
    if (current.deletingAt !== null) {
      if (nowMs - Date.parse(current.deletingAt) < ttlSec * 1000) {
        return null;
      }
    }
    const marker = new Date(nowMs);
    this.providers.set(id, { ...current, deletingAt: marker.toISOString() });
    return marker;
  }

  async clearDeleting(id: string, expectedDeletingAt: Date): Promise<boolean> {
    const current = this.providers.get(id);
    if (!current || current.deletingAt !== expectedDeletingAt.toISOString()) {
      return false;
    }
    this.providers.set(id, { ...current, deletingAt: null });
    return true;
  }

  async disableByCredentialIds(
    credentialMetadataIds: readonly string[],
    updatedAt: Date,
  ): Promise<number> {
    const set = new Set(credentialMetadataIds);
    let count = 0;
    for (const [id, item] of this.providers) {
      if (
        item.credentialMetadataId &&
        set.has(item.credentialMetadataId) &&
        item.status !== 'disabled'
      ) {
        this.providers.set(id, {
          ...item,
          status: 'disabled',
          updatedAt: updatedAt.toISOString(),
        });
        count += 1;
      }
    }
    return count;
  }

  async deleteById(id: string, expectedDeletingAt?: Date): Promise<boolean> {
    const current = this.providers.get(id);
    if (!current) return false;
    if (
      expectedDeletingAt !== undefined &&
      current.deletingAt !== expectedDeletingAt.toISOString()
    ) {
      return false;
    }
    return this.providers.delete(id);
  }
}

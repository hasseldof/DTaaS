import { Injectable } from '@nestjs/common';
import type {
  AuthzDecision,
  CallerIdentity,
  CredentialResourceMeta,
  OwnedResourceMeta,
  ReadScopeFilter,
} from './auth.types.js';
import type { IAuthorizationPolicy } from './interfaces/authorization-policy.interface.js';

const ALLOW: AuthzDecision = { allowed: true };
const NOT_FOUND: AuthzDecision = { allowed: false, reason: 'not_found' };
const FORBIDDEN: AuthzDecision = { allowed: false, reason: 'forbidden' };

function isOwnerUser(caller: CallerIdentity, meta: OwnedResourceMeta): boolean {
  return meta.ownerType === 'user' && meta.ownerId === caller.sub;
}

@Injectable()
export default class AccessPolicy implements IAuthorizationPolicy {
  canViewExecution(
    caller: CallerIdentity,
    meta: OwnedResourceMeta,
  ): AuthzDecision {
    return isOwnerUser(caller, meta) ? ALLOW : NOT_FOUND;
  }

  canMutateExecution(
    caller: CallerIdentity,
    meta: OwnedResourceMeta,
  ): AuthzDecision {
    return isOwnerUser(caller, meta) ? ALLOW : NOT_FOUND;
  }

  readableExecutionFilter(caller: CallerIdentity): ReadScopeFilter {
    return { userId: caller.sub, includePlatform: false };
  }

  canViewCredential(
    caller: CallerIdentity,
    meta: CredentialResourceMeta,
  ): AuthzDecision {
    if (isOwnerUser(caller, meta)) return ALLOW;
    if (meta.ownerType === 'platform' && meta.domain !== 'compute_provider') {
      return ALLOW;
    }
    return NOT_FOUND;
  }

  canMutateCredential(
    caller: CallerIdentity,
    meta: CredentialResourceMeta,
  ): AuthzDecision {
    if (isOwnerUser(caller, meta)) return ALLOW;
    if (meta.ownerType === 'platform' && meta.domain !== 'compute_provider') {
      return FORBIDDEN;
    }
    return NOT_FOUND;
  }

  canBindCredential(
    caller: CallerIdentity,
    meta: CredentialResourceMeta,
    domain: string,
  ): AuthzDecision {
    if (!isOwnerUser(caller, meta) && meta.ownerType !== 'platform') {
      return NOT_FOUND;
    }
    if (domain === 'compute_provider' || meta.domain === 'compute_provider') {
      return FORBIDDEN;
    }
    return ALLOW;
  }

  readableCredentialFilter(caller: CallerIdentity): ReadScopeFilter {
    return { userId: caller.sub, includePlatform: true };
  }

  canViewComputeProvider(
    caller: CallerIdentity,
    meta: OwnedResourceMeta,
  ): AuthzDecision {
    if (isOwnerUser(caller, meta) || meta.ownerType === 'platform') {
      return ALLOW;
    }
    return NOT_FOUND;
  }

  canMutateComputeProvider(
    caller: CallerIdentity,
    meta: OwnedResourceMeta,
  ): AuthzDecision {
    if (isOwnerUser(caller, meta)) return ALLOW;
    if (meta.ownerType === 'platform') return FORBIDDEN;
    return NOT_FOUND;
  }

  canUseComputeProvider(
    caller: CallerIdentity,
    meta: OwnedResourceMeta,
  ): AuthzDecision {
    return this.canViewComputeProvider(caller, meta);
  }

  readableComputeProviderFilter(caller: CallerIdentity): ReadScopeFilter {
    return { userId: caller.sub, includePlatform: true };
  }
}

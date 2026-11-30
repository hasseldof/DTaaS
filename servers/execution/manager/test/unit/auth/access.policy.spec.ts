import { describe, expect, it } from '@jest/globals';
import AccessPolicy from '../../../src/auth/access.policy.js';
import type { CallerIdentity } from '../../../src/auth/auth.types.js';
import HttpAuthzMapper from '../../../src/auth/http-authz.mapper.js';
import { AppError } from '../../../src/common/errors/app.error.js';

describe('AccessPolicy', () => {
  const policy = new AccessPolicy();
  const mapper = new HttpAuthzMapper();
  const alice: CallerIdentity = { sub: 'alice-sub' };
  const bob: CallerIdentity = { sub: 'bob-sub' };

  it('enforces owner-only execution viewing, mutation and filter', () => {
    const aliceExec = { ownerType: 'user' as const, ownerId: 'alice-sub' };
    expect(policy.canViewExecution(alice, aliceExec)).toEqual({
      allowed: true,
    });
    expect(policy.canMutateExecution(alice, aliceExec)).toEqual({
      allowed: true,
    });

    expect(policy.canViewExecution(bob, aliceExec)).toEqual({
      allowed: false,
      reason: 'not_found',
    });
    expect(policy.canMutateExecution(bob, aliceExec)).toEqual({
      allowed: false,
      reason: 'not_found',
    });
    expect(policy.readableExecutionFilter(alice)).toEqual({
      userId: 'alice-sub',
      includePlatform: false,
    });
  });

  it('enforces credential visibility, platform compute_provider hiding, and binding rules', () => {
    const aliceCred = {
      ownerType: 'user' as const,
      ownerId: 'alice-sub',
      domain: 'external_service',
    };
    const platformAssetCred = {
      ownerType: 'platform' as const,
      ownerId: null,
      domain: 'asset_store',
    };
    const platformProviderCred = {
      ownerType: 'platform' as const,
      ownerId: null,
      domain: 'compute_provider',
    };
    const aliceProviderCred = {
      ownerType: 'user' as const,
      ownerId: 'alice-sub',
      domain: 'compute_provider',
    };

    expect(policy.canViewCredential(alice, aliceCred)).toEqual({
      allowed: true,
    });
    expect(policy.canViewCredential(bob, aliceCred)).toEqual({
      allowed: false,
      reason: 'not_found',
    });
    expect(policy.canViewCredential(alice, platformAssetCred)).toEqual({
      allowed: true,
    });
    expect(policy.canViewCredential(alice, platformProviderCred)).toEqual({
      allowed: false,
      reason: 'not_found',
    });

    expect(policy.canMutateCredential(alice, aliceCred)).toEqual({
      allowed: true,
    });
    expect(policy.canMutateCredential(bob, aliceCred)).toEqual({
      allowed: false,
      reason: 'not_found',
    });
    expect(policy.canMutateCredential(alice, platformAssetCred)).toEqual({
      allowed: false,
      reason: 'forbidden',
    });
    expect(policy.canMutateCredential(alice, platformProviderCred)).toEqual({
      allowed: false,
      reason: 'not_found',
    });

    expect(
      policy.canBindCredential(alice, platformAssetCred, 'asset_store'),
    ).toEqual({ allowed: true });
    expect(
      policy.canBindCredential(alice, platformProviderCred, 'compute_provider'),
    ).toEqual({ allowed: false, reason: 'forbidden' });
    expect(
      policy.canBindCredential(alice, aliceProviderCred, 'compute_provider'),
    ).toEqual({ allowed: false, reason: 'forbidden' });
    expect(
      policy.canBindCredential(bob, aliceProviderCred, 'compute_provider'),
    ).toEqual({ allowed: false, reason: 'not_found' });
    expect(policy.readableCredentialFilter(alice)).toEqual({
      userId: 'alice-sub',
      includePlatform: true,
    });
  });

  it('enforces compute provider visibility, usage and mutation rules', () => {
    const aliceCp = { ownerType: 'user' as const, ownerId: 'alice-sub' };
    const platformCp = { ownerType: 'platform' as const, ownerId: null };

    expect(policy.canViewComputeProvider(alice, aliceCp)).toEqual({
      allowed: true,
    });
    expect(policy.canUseComputeProvider(alice, platformCp)).toEqual({
      allowed: true,
    });
    expect(policy.canViewComputeProvider(bob, aliceCp)).toEqual({
      allowed: false,
      reason: 'not_found',
    });
    expect(policy.canMutateComputeProvider(alice, platformCp)).toEqual({
      allowed: false,
      reason: 'forbidden',
    });
    expect(policy.canMutateComputeProvider(bob, aliceCp)).toEqual({
      allowed: false,
      reason: 'not_found',
    });
    expect(policy.readableComputeProviderFilter(alice)).toEqual({
      userId: 'alice-sub',
      includePlatform: true,
    });
  });

  it('maps denied AuthzDecision to 404 or 403 AppError in HttpAuthzMapper', () => {
    expect(() =>
      mapper.assertAllowed({ allowed: true }, 'Execution'),
    ).not.toThrow();

    try {
      mapper.assertAllowed(
        { allowed: false, reason: 'not_found' },
        'Execution',
      );
      throw new Error('Expected not_found');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).status).toBe(404);
    }

    try {
      mapper.assertAllowed(
        { allowed: false, reason: 'forbidden' },
        'Compute provider',
      );
      throw new Error('Expected forbidden');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).status).toBe(403);
    }
  });
});

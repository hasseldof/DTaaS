import { describe, expect, it } from '@jest/globals';
import {
  type ComputeProviderRecord,
  evaluatePlacement,
  type PlacementRequest,
} from '../../../src/provider-registry/index.js';

function makeProvider(
  overrides: Partial<ComputeProviderRecord>,
): ComputeProviderRecord {
  return {
    id: '0194b8c2-0000-7000-8000-000000000001',
    name: 'prov-1',
    displayName: 'Provider 1',
    ownerType: 'platform',
    ownerId: null,
    providerKind: 'docker',
    os: 'linux',
    arch: 'amd64',
    isContinuousSupported: true,
    maxJobDurationSec: 0,
    priority: 0,
    capabilities: { gpuCount: 0 },
    config: { url: 'http://docker:2375', defaultUser: '1000:1000' },
    credentialMetadataId: null,
    managedBy: 'config',
    status: 'ready',
    deletingAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function makePlacementRequest(
  overrides: {
    mode?: PlacementRequest['mode'];
    infrastructure?: Partial<PlacementRequest['infrastructure']>;
  } = {},
): PlacementRequest {
  return {
    mode: overrides.mode ?? 'one_off',
    infrastructure: {
      image: 'alpine:3.21',
      timeouts: {
        stagingSec: 300,
        saveSec: 120,
        terminateSec: 60,
      },
      ...overrides.infrastructure,
    },
  };
}

describe('evaluatePlacement', () => {
  const alice = { sub: 'alice' };

  it('applies deterministic 3-level tie-breaker (user > platform, priority, name ASC)', () => {
    const platHigh = makeProvider({
      id: 'p-1',
      name: 'plat-high',
      ownerType: 'platform',
      priority: 100,
    });
    const userLow = makeProvider({
      id: 'u-1',
      name: 'user-z',
      ownerType: 'user',
      ownerId: 'alice',
      priority: 1,
    });
    const userHigh = makeProvider({
      id: 'u-2',
      name: 'user-b',
      ownerType: 'user',
      ownerId: 'alice',
      priority: 5,
    });
    const userHighAlpha = makeProvider({
      id: 'u-3',
      name: 'user-a',
      ownerType: 'user',
      ownerId: 'alice',
      priority: 5,
    });

    expect(
      evaluatePlacement(alice, [platHigh, userLow], makePlacementRequest()).id,
    ).toBe('u-1');
    expect(
      evaluatePlacement(
        alice,
        [userLow, userHigh, userHighAlpha],
        makePlacementRequest(),
      ).id,
    ).toBe('u-3');
  });

  it('filters by capabilities (GPU, ceilings), OS/arch, continuous support, and excludes disabled/deleting', () => {
    const std = makeProvider({
      id: 'std',
      name: 'docker-standard',
      capabilities: { gpuCount: 0, maxMemoryMb: 1024 },
    });
    const gpu = makeProvider({
      id: 'gpu',
      name: 'docker-gpu',
      capabilities: { gpuCount: 1, maxMemoryMb: 8192 },
    });
    const deletingGpu = makeProvider({
      id: 'del',
      name: 'docker-gpu-del',
      capabilities: { gpuCount: 2 },
      deletingAt: '2026-12-02T10:00:00.000Z',
    });

    const selected = evaluatePlacement(
      alice,
      [std, gpu, deletingGpu],
      makePlacementRequest({
        infrastructure: { resources: { gpuCount: 1, memoryMb: 2048 } },
      }),
    );
    expect(selected.id).toBe('gpu');
  });

  it('enforces NF6 anti-enumeration on out-of-scope pins and rejects continuous/pullCred on gitlab without rejecting maxRuntimeSec', () => {
    const bobDocker = makeProvider({
      id: 'bob-id',
      name: 'bob-docker',
      ownerType: 'user',
      ownerId: 'bob',
    });
    const gitlab = makeProvider({
      id: 'gl-id',
      name: 'gitlab-ci',
      providerKind: 'gitlab',
      isContinuousSupported: false,
      maxJobDurationSec: 3600,
      config: { url: 'https://gitlab.example.org', project: 'a/b' },
    });

    expect(() =>
      evaluatePlacement(
        alice,
        [bobDocker],
        makePlacementRequest({
          infrastructure: { provider: { scope: 'user', name: 'bob-docker' } },
        }),
      ),
    ).toThrow(/unavailable or not found/i);

    expect(() =>
      evaluatePlacement(
        alice,
        [gitlab],
        makePlacementRequest({
          mode: 'continuous',
          infrastructure: {
            provider: { scope: 'platform', name: 'gitlab-ci' },
            imagePullCredentialRef: { scope: 'user', name: 'reg-auth' },
          },
        }),
      ),
    ).toThrow(/continuous mode is not supported.*pull credentials/i);

    // maxRuntimeSec is a maximum cutoff, not a minimum required duration — placement accepts it
    expect(
      evaluatePlacement(
        alice,
        [gitlab],
        makePlacementRequest({
          mode: 'one_off',
          infrastructure: {
            provider: { scope: 'platform', name: 'gitlab-ci' },
            timeouts: {
              stagingSec: 300,
              maxRuntimeSec: 7200,
              saveSec: 120,
              terminateSec: 60,
            },
          },
        }),
      ).id,
    ).toBe('gl-id');
  });

  it('returns per-provider rejection diagnostics on automatic placement failure without leaking invisible providers', () => {
    const bobGpu = makeProvider({
      id: 'bob-gpu',
      name: 'bob-secret-gpu',
      ownerType: 'user',
      ownerId: 'bob',
      capabilities: { gpuCount: 4 },
    });
    const cpuOnly = makeProvider({
      id: 'plat-cpu',
      name: 'docker-cpu',
      capabilities: { gpuCount: 0 },
    });
    const armHost = makeProvider({
      id: 'plat-arm',
      name: 'docker-arm',
      arch: 'arm64',
      capabilities: { gpuCount: 1 },
    });

    let thrown: unknown;
    try {
      evaluatePlacement(
        alice,
        [bobGpu, cpuOnly, armHost],
        makePlacementRequest({
          infrastructure: {
            arch: 'amd64',
            resources: { gpuCount: 1 },
          },
        }),
      );
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toMatchObject({
      status: 400,
      issues: [
        {
          path: 'computeProviders.docker-cpu',
          code: 'incompatible_provider',
          message: expect.stringMatching(/requires 1 GPU/i),
        },
        {
          path: 'computeProviders.docker-arm',
          code: 'incompatible_provider',
          message: expect.stringMatching(
            /arch "arm64" does not match "amd64"/i,
          ),
        },
      ],
    });
    expect(JSON.stringify(thrown)).not.toContain('bob-secret-gpu');
  });
});

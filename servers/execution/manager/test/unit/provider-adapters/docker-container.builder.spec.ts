import { describe, expect, it } from '@jest/globals';
import type { NormalizedDtConfig } from '../../../src/dt-configuration/index.js';
import {
  buildContainerCreateOptions,
  buildNetworkCreateOptions,
  parseNonRootUser,
} from '../../../src/provider-adapters/index.js';
import type { ComputeProviderSnapshot } from '../../../src/provider-registry/index.js';

function makeSnapshot(
  defaultUser?: string,
  defaultLimits?: { cpuCores?: number; memoryMb?: number; pidsLimit?: number },
): ComputeProviderSnapshot {
  return {
    computeProviderId: 'cp-1',
    name: 'local-docker',
    providerKind: 'docker',
    config: { url: 'http://docker-socket-proxy:2375', defaultUser },
    capabilities: { gpuCount: 0, defaultLimits },
  };
}

function makeConfig(
  overrides: Partial<NormalizedDtConfig> = {},
): NormalizedDtConfig {
  return {
    schemaVersion: '0.1-alpha',
    metadata: { dtId: 'dt-1', version: '1.0.0' },
    stagedArtifacts: [
      {
        name: 'main-dt',
        assetType: 'dt',
        mountPath: '/workspace',
        source: { kind: 'inline', files: { 'run.sh': 'echo hi' } },
      },
    ],
    runtimeConnections: [],
    runtimeParameters: {},
    compute: {
      platform: 'DOCKER',
      mode: 'ONE_OFF',
      runtimeImage: 'alpine:3.20',
      timeouts: {
        stagingTimeoutSec: 60,
        maxRuntimeSec: 300,
        saveTimeoutSec: 30,
        terminateTimeoutSec: 30,
      },
    },
    lifecycleCommands: {
      execute: ['/workspace/run.sh'],
    },
    rawDocument: {},
    ...overrides,
  };
}

describe('docker-container.builder', () => {
  it('enforces non-root numeric uid:gid parsing and rejects root', () => {
    expect(parseNonRootUser()).toEqual({
      user: '1000:1000',
      uid: 1000,
      gid: 1000,
    });
    expect(parseNonRootUser('1001:2002')).toEqual({
      user: '1001:2002',
      uid: 1001,
      gid: 2002,
    });
    expect(() => parseNonRootUser('0:0')).toThrow(/non-root/);
    expect(() => parseNonRootUser('root')).toThrow(/non-root/);
  });

  it('builds offline hardened container without dangling DTAAS_RUNTIME_CONFIG or tmpfs gate', () => {
    const netOpts = buildNetworkCreateOptions('exec-1', makeConfig());
    expect(netOpts).toEqual({
      Name: 'dtaas-exec-exec-1',
      Driver: 'bridge',
      Internal: true,
      Labels: { 'dtaas.managed': 'true', 'dtaas.execution-id': 'exec-1' },
    });

    const containerOpts = buildContainerCreateOptions(
      'exec-1',
      makeConfig(),
      makeSnapshot(),
    );
    expect(containerOpts.name).toBe('dtaas-exec-exec-1');
    expect(containerOpts.User).toBe('1000:1000');
    expect(containerOpts.WorkingDir).toBe('/workspace');
    expect(containerOpts.Entrypoint).toEqual([]);
    expect(containerOpts.Cmd).toEqual(['/workspace/run.sh']);
    expect(containerOpts.Env).toEqual(['DTAAS_EXECUTION_ID=exec-1']);
    expect(containerOpts.HostConfig.Privileged).toBe(false);
    expect(containerOpts.HostConfig.AutoRemove).toBe(false);
    expect(containerOpts.HostConfig.CapDrop).toEqual(['ALL']);
    expect(containerOpts.HostConfig.SecurityOpt).toEqual([
      'no-new-privileges:true',
    ]);
    expect(containerOpts.HostConfig.Tmpfs).toBeUndefined();
    expect(containerOpts.HostConfig.PidsLimit).toBe(256);
    expect(containerOpts.HostConfig.NetworkMode).toBe('dtaas-exec-exec-1');
  });

  it('configures egress bridge, ready-gate Entrypoint, uid-matched tmpfs, and MiB/NanoCpus limits when runtime connections/resources exist', () => {
    const cfg = makeConfig({
      runtimeConnections: [
        {
          alias: 'db',
          origin: 'external_service',
          kind: 'influxdb',
          endpoint: 'https://influx.lab.example.org:8086',
        },
      ],
      runtimeParameters: { alpha: 1 },
      compute: {
        platform: 'DOCKER',
        mode: 'CONTINUOUS',
        runtimeImage: 'python:3.12-slim',
        resources: { cpuCores: 1.5, memoryMb: 512, pidsLimit: 128 },
        timeouts: {
          stagingTimeoutSec: 60,
          maxRuntimeSec: 0,
          saveTimeoutSec: 30,
          terminateTimeoutSec: 30,
        },
      },
    });

    const netOpts = buildNetworkCreateOptions('exec-2', cfg);
    expect(netOpts.Internal).toBe(false);

    const opts = buildContainerCreateOptions(
      'exec-2',
      cfg,
      makeSnapshot('1005:1005'),
    );
    expect(opts.User).toBe('1005:1005');
    expect(opts.Env).toEqual([
      'DTAAS_EXECUTION_ID=exec-2',
      'DTAAS_RUNTIME_CONFIG=/run/dt-runtime/connections.json',
    ]);
    expect(opts.Entrypoint[0]).toBe('/bin/sh');
    expect(opts.Entrypoint[2]).toContain('/run/dt-runtime/.ready');
    expect(opts.Cmd).toEqual(['/workspace/run.sh']);
    expect(opts.HostConfig.Tmpfs).toEqual({
      '/run/dt-runtime':
        'rw,noexec,nosuid,size=16m,mode=0700,uid=1005,gid=1005',
    });
    expect(opts.HostConfig.NanoCpus).toBe(1_500_000_000);
    expect(opts.HostConfig.Memory).toBe(512 * 1024 * 1024);
    expect(opts.HostConfig.MemorySwap).toBe(512 * 1024 * 1024);
    expect(opts.HostConfig.PidsLimit).toBe(128);
  });
});

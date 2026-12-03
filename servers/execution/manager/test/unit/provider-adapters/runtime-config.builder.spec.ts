import { describe, expect, it } from '@jest/globals';
import type { ResolvedSecrets } from '../../../src/credentials/index.js';
import type { NormalizedDtConfig } from '../../../src/dt-configuration/index.js';
import {
  buildRuntimeConfigBundle,
  collectLifecycleExecutablePaths,
  needsDockerRuntimeBundle,
} from '../../../src/provider-adapters/index.js';

function makeConfig(
  overrides: Partial<NormalizedDtConfig> = {},
): NormalizedDtConfig {
  return {
    schemaVersion: '0.1-alpha',
    metadata: { dtId: 'incubator-twin', version: '1.0.0' },
    stagedArtifacts: [
      {
        name: 'code',
        assetType: 'dt',
        mountPath: '/dt',
        source: { kind: 'git', uri: 'https://gitlab.example.org/dt.git' },
        credentialRef: { scope: 'user', name: 'git-pat' },
      },
    ],
    runtimeConnections: [
      {
        alias: 'historical_s3',
        origin: 'linked_data',
        kind: 's3',
        endpoint: 's3://datasets/2026/',
        credentialRef: { scope: 'user', name: 's3-key' },
      },
      {
        alias: 'timeseries_db',
        origin: 'external_service',
        kind: 'influxdb',
        endpoint: 'https://influx.lab.example.org:8086',
        config: { org: 'lab' },
        credentialRef: { scope: 'user', name: 'influx-tok' },
      },
      {
        alias: 'incubator_box_01',
        origin: 'physical_twin',
        kind: 'mqtt',
        endpoint: 'mqtts://incubator.lab.example.org:8883',
        config: { targetTempC: 37.5 },
        credentialRef: { scope: 'user', name: 'pt-auth' },
      },
    ],
    runtimeParameters: { stepSizeSec: 3.0 },
    compute: {
      platform: 'DOCKER',
      mode: 'CONTINUOUS',
      runtimeImage: 'python:3.12-slim',
      timeouts: {
        stagingTimeoutSec: 120,
        maxRuntimeSec: 0,
        saveTimeoutSec: 30,
        terminateTimeoutSec: 30,
      },
    },
    lifecycleCommands: {
      execute: ['python', '/dt/main.py'],
      save: ['scripts/save.sh'],
      terminate: ['/dt/bin/stop'],
    },
    rawDocument: {},
    ...overrides,
  };
}

describe('runtime-config.builder', () => {
  it('builds spec-aligned runtime bundle and strips provider, registry, and Docker staging credentials', () => {
    const config = makeConfig();
    const secrets: ResolvedSecrets = {
      compute_provider: { kind: 'token', token: 'SUPER_SECRET_PROVIDER_TOKEN' },
      image_registry: {
        kind: 'basic',
        username: 'reg',
        password: 'SUPER_SECRET_REG_PASSWORD',
      },
      'staged:code': { kind: 'token', token: 'STAGING_GIT_PAT' },
      'linked_data:historical_s3': {
        kind: 'key_pair',
        accessKey: 'AK',
        secretKey: 'SK',
      },
      'external_service:timeseries_db': { kind: 'token', token: 'INFLUX_TOK' },
      'physical_twin:incubator_box_01': {
        kind: 'basic',
        username: 'dt',
        password: 'PT_PASS',
      },
    };

    const dockerBundle = buildRuntimeConfigBundle('exec-1', config, secrets, {
      includeStagedAssets: false,
    });
    expect(dockerBundle.stagedAssets).toEqual([]);
    expect(dockerBundle.parameters).toEqual({ stepSizeSec: 3.0 });
    expect(dockerBundle.linkedAssets['historical_s3']).toEqual({
      storeType: 's3',
      uri: 's3://datasets/2026/',
      credential: { kind: 'key_pair', accessKey: 'AK', secretKey: 'SK' },
    });
    expect(dockerBundle.externalServices['timeseries_db']).toEqual({
      serviceType: 'influxdb',
      endpoint: 'https://influx.lab.example.org:8086',
      config: { org: 'lab' },
      credential: { kind: 'token', token: 'INFLUX_TOK' },
    });
    expect(dockerBundle.physicalTwins['incubator_box_01']).toEqual({
      protocol: 'mqtt',
      endpoint: 'mqtts://incubator.lab.example.org:8883',
      parameters: { targetTempC: 37.5 },
      credential: { kind: 'basic', username: 'dt', password: 'PT_PASS' },
    });

    const serializedDocker = JSON.stringify(dockerBundle);
    expect(serializedDocker).not.toContain('SUPER_SECRET_PROVIDER_TOKEN');
    expect(serializedDocker).not.toContain('SUPER_SECRET_REG_PASSWORD');
    expect(serializedDocker).not.toContain('STAGING_GIT_PAT');

    const gitlabBundle = buildRuntimeConfigBundle('exec-1', config, secrets, {
      includeStagedAssets: true,
    });
    expect(gitlabBundle.stagedAssets).toHaveLength(1);
    expect(gitlabBundle.stagedAssets[0]).toMatchObject({
      name: 'code',
      mountPath: '/dt',
      credential: { kind: 'token', token: 'STAGING_GIT_PAT' },
    });
    expect(JSON.stringify(gitlabBundle)).not.toContain(
      'SUPER_SECRET_PROVIDER_TOKEN',
    );
  });

  it('computes needsDockerRuntimeBundle and lifecycle executable paths', () => {
    expect(needsDockerRuntimeBundle(makeConfig())).toBe(true);
    expect(
      needsDockerRuntimeBundle(
        makeConfig({ runtimeConnections: [], runtimeParameters: {} }),
      ),
    ).toBe(false);

    const execPaths = collectLifecycleExecutablePaths(makeConfig(), '/dt');
    expect(execPaths).toEqual(new Set(['/dt/scripts/save.sh', '/dt/bin/stop']));
  });
});

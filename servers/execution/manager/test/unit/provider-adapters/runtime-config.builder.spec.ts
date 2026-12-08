import { describe, expect, it } from '@jest/globals';
import type { ResolvedSecrets } from '../../../src/credentials/index.js';
import type { NormalizedDtConfig } from '../../../src/dt-configuration/index.js';
import {
  buildGitLabJobSpec,
  buildRuntimeConfigBundle,
  collectLifecycleExecutablePaths,
  hasRuntimeConfigData,
} from '../../../src/provider-adapters/index.js';

function makeConfig(
  overrides: Partial<NormalizedDtConfig> = {},
): NormalizedDtConfig {
  return {
    manifest: {
      id: 'incubator-twin',
      version: '1.0.0',
      mode: 'continuous',
      workingDir: '/dt',
      lifecycle: {
        execute: ['python', '/dt/main.py'],
        save: ['scripts/save.sh'],
        terminate: ['/dt/bin/stop'],
      },
      parameters: { stepSizeSec: 3.0 },
    },
    assets: [
      {
        name: 'code',
        mode: 'stage',
        targetPath: '/dt',
        source: {
          type: 'git',
          uri: 'https://gitlab.example.org/dt.git',
          branch: 'main',
          credentialRef: { scope: 'user', name: 'git-pat' },
        },
        parameters: { stiffness: 2.5 },
      },
      {
        name: 'historical_s3',
        mode: 'link',
        source: {
          type: 's3',
          uri: 's3://datasets/2026/',
          credentialRef: { scope: 'user', name: 's3-key' },
        },
      },
      {
        name: 'linked_git',
        mode: 'link',
        source: {
          type: 'git',
          uri: 'https://gitlab.example.org/data.git',
          tag: 'v2.0',
          subpath: 'cal',
        },
      },
    ],
    infrastructure: {
      image: 'python:3.12-slim',
      timeouts: {
        stagingSec: 120,
        saveSec: 30,
        terminateSec: 30,
      },
    },
    externalServices: [
      {
        name: 'timeseries_db',
        endpoint: 'https://influx.lab.example.org:8086',
        config: { org: 'lab' },
        credentialRef: { scope: 'user', name: 'influx-tok' },
      },
    ],
    physicalTwins: [
      {
        name: 'incubator_box_01',
        connections: [
          {
            via: 'timeseries_db',
            config: { topics: ['t/1'] },
          },
          {
            endpoint: 'mqtts://incubator.lab.example.org:8883',
            credentialRef: { scope: 'user', name: 'pt-auth' },
          },
        ],
        parameters: { targetTempC: 37.5 },
      },
    ],
    rawDocuments: [],
    ...overrides,
  };
}

describe('runtime-config.builder', () => {
  it('builds pure DTAAS_RUNTIME_CONFIG (zero staging/provider/registry secrets) and separate DTAAS_JOB_SPEC', () => {
    const config = makeConfig();
    const secrets: ResolvedSecrets = {
      compute_provider: { kind: 'token', token: 'SUPER_SECRET_PROVIDER_TOKEN' },
      image_registry: {
        kind: 'basic',
        username: 'reg',
        password: 'SUPER_SECRET_REG_PASSWORD',
      },
      'staged:code': { kind: 'token', token: 'STAGING_GIT_PAT' },
      'linked:historical_s3': {
        kind: 'key_pair',
        accessKey: 'AK',
        secretKey: 'SK',
      },
      'external_service:timeseries_db': { kind: 'token', token: 'INFLUX_TOK' },
      'physical_twin:incubator_box_01:1': {
        kind: 'basic',
        username: 'dt',
        password: 'PT_PASS',
      },
    };

    const bundle = buildRuntimeConfigBundle('exec-1', config, secrets);
    expect(bundle.dtId).toBe('incubator-twin');
    expect(bundle.parameters).toEqual({ stepSizeSec: 3.0 });
    expect(bundle.assets['code']).toEqual({
      mode: 'stage',
      targetPath: '/dt',
      parameters: { stiffness: 2.5 },
    });
    expect(bundle.assets['historical_s3']).toEqual({
      mode: 'link',
      sourceType: 's3',
      uri: 's3://datasets/2026/',
      credential: { kind: 'key_pair', accessKey: 'AK', secretKey: 'SK' },
      parameters: {},
    });
    expect(bundle.assets['linked_git']).toEqual({
      mode: 'link',
      sourceType: 'git',
      uri: 'https://gitlab.example.org/data.git',
      tag: 'v2.0',
      subpath: 'cal',
      parameters: {},
    });
    expect(bundle.externalServices['timeseries_db']).toEqual({
      endpoint: 'https://influx.lab.example.org:8086',
      config: { org: 'lab' },
      credential: { kind: 'token', token: 'INFLUX_TOK' },
    });
    expect(bundle.physicalTwins['incubator_box_01']).toEqual({
      connections: [
        { via: 'timeseries_db', config: { topics: ['t/1'] } },
        {
          endpoint: 'mqtts://incubator.lab.example.org:8883',
          credential: { kind: 'basic', username: 'dt', password: 'PT_PASS' },
        },
      ],
      parameters: { targetTempC: 37.5 },
    });

    const serializedBundle = JSON.stringify(bundle);
    expect(serializedBundle).not.toContain('SUPER_SECRET_PROVIDER_TOKEN');
    expect(serializedBundle).not.toContain('SUPER_SECRET_REG_PASSWORD');
    expect(serializedBundle).not.toContain('STAGING_GIT_PAT');

    const jobSpec = buildGitLabJobSpec(config, secrets);
    expect(jobSpec.dtId).toBe('incubator-twin');
    expect(jobSpec.workingDir).toBe('/dt');
    expect(jobSpec.lifecycle.execute).toEqual(['python', '/dt/main.py']);
    expect(jobSpec.staged).toHaveLength(1);
    expect(jobSpec.staged[0]).toMatchObject({
      name: 'code',
      targetPath: '/dt',
      source: {
        type: 'git',
        uri: 'https://gitlab.example.org/dt.git',
        branch: 'main',
      },
      credential: { kind: 'token', token: 'STAGING_GIT_PAT' },
    });
    expect(JSON.stringify(jobSpec)).not.toContain(
      'SUPER_SECRET_PROVIDER_TOKEN',
    );
  });

  it('computes hasRuntimeConfigData and lifecycle executable paths', () => {
    expect(hasRuntimeConfigData(makeConfig())).toBe(true);
    expect(
      hasRuntimeConfigData(
        makeConfig({
          manifest: {
            id: 'bare',
            version: null,
            mode: 'one_off',
            lifecycle: { execute: ['/dt/run.sh'] },
          },
          assets: [
            {
              name: 'plain',
              mode: 'stage',
              targetPath: '/dt',
              source: { type: 'inline', files: { 'run.sh': 'echo ok' } },
            },
          ],
          externalServices: [],
          physicalTwins: [],
        }),
      ),
    ).toBe(false);

    const execPaths = collectLifecycleExecutablePaths(makeConfig(), '/dt');
    expect(execPaths).toEqual(
      new Set(['/dt/main.py', '/dt/scripts/save.sh', '/dt/bin/stop']),
    );
  });
});

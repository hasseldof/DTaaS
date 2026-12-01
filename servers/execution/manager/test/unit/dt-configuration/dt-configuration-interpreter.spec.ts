import { describe, expect, it } from '@jest/globals';
import {
  ConfigurationValidationError,
  DtConfigurationInterpreter,
  type IDtConfigSchemaParser,
  type NormalizedDtConfig,
} from '../../../src/dt-configuration/index.js';

const FULL_DOCKER_YAML = `
schemaVersion: "0.1-alpha"
metadata:
  dtId: incubator-twin
  version: "1.0.0"

assets:
  lifecycle:
    execute: [/bin/sh, /dt/assets/dt/lifecycle/execute]
    save: [/bin/sh, /dt/assets/dt/lifecycle/save]
    terminate: [/bin/sh, /dt/assets/dt/lifecycle/terminate]
  parameters:
    modelVariant: four-parameter
    stepSizeSec: 3.0
  items:
    - name: dt-files
      assetType: dt
      mode: stage
      store:
        type: git
        uri: https://gitlab.example.org/alice/incubator.git
        ref: main
        subpath: dt
      mountPath: /dt/assets/dt
      credentialRef: { scope: user, name: alice-git }

    - name: inline-overlay
      assetType: data
      mode: stage
      store:
        type: inline
        files:
          config.json: '{"enabled":true}'
      mountPath: /dt/assets/dt

    - name: historical-dataset
      assetType: data
      mode: link
      store: { type: s3, uri: "s3://datasets/2026/" }
      alias: historical_s3
      credentialRef: { scope: user, name: alice-s3 }

infrastructure:
  platform: ANY_CONTAINER
  computeProvider: { scope: user, name: alice-docker }
  os: linux
  arch: amd64
  mode: CONTINUOUS
  runtimeImage: registry.example.org/dt/python-fmi:3.12
  imagePullCredentialRef: { scope: user, name: alice-reg }
  resources: { cpuCores: 2, memoryMb: 2048, pidsLimit: 256, gpuCount: 0 }
  timeouts:
    stagingTimeoutSec: 300
    maxRuntimeSec: 0
    saveTimeoutSec: 120
    terminateTimeoutSec: 60

externalServices:
  - alias: timeseries_db
    serviceType: influxdb
    endpoint: https://influx.lab.example.org:8086
    config: { org: lab, bucket: incubator_raw }
    credentialRef: { scope: user, name: alice-influx }

physicalTwins:
  - alias: incubator_box_01
    protocol: mqtt
    endpoint: mqtts://incubator.lab.example.org:8883
    parameters: { targetTempC: 37.5, sampleIntervalSec: 3 }
    credentialRef: { scope: user, name: alice-pt-mqtt }
`;

function expectValidationFailure(
  fn: () => unknown,
  expectedCode: string,
): ConfigurationValidationError {
  try {
    fn();
    throw new Error(`Expected ConfigurationValidationError (${expectedCode})`);
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(ConfigurationValidationError);
    const validationErr = error as ConfigurationValidationError;
    const codes = validationErr.issues.map((i) => i.code);
    expect(codes).toContain(expectedCode);
    return validationErr;
  }
}

describe('DtConfigurationInterpreter', () => {
  const interpreter = new DtConfigurationInterpreter();

  it('parses and normalizes full 0.1-alpha Docker continuous YAML', () => {
    const normalized = interpreter.interpret(FULL_DOCKER_YAML);

    expect(normalized.schemaVersion).toBe('0.1-alpha');
    expect(normalized.metadata).toEqual({
      dtId: 'incubator-twin',
      version: '1.0.0',
    });
    expect(normalized.stagedArtifacts).toHaveLength(2);
    expect(normalized.stagedArtifacts[0]).toEqual({
      name: 'dt-files',
      assetType: 'dt',
      mountPath: '/dt/assets/dt',
      source: {
        kind: 'git',
        uri: 'https://gitlab.example.org/alice/incubator.git',
        ref: 'main',
        subpath: 'dt',
      },
      credentialRef: { scope: 'user', name: 'alice-git' },
    });
    expect(normalized.runtimeConnections).toHaveLength(3);
    expect(
      normalized.runtimeConnections.map((c) => [c.origin, c.alias]),
    ).toEqual([
      ['linked_data', 'historical_s3'],
      ['external_service', 'timeseries_db'],
      ['physical_twin', 'incubator_box_01'],
    ]);
    expect(normalized.compute.providerPin).toEqual({
      kind: 'name',
      scope: 'user',
      name: 'alice-docker',
    });
  });

  it('parses offline Docker one-off and GitLab one-off (with dtName fallback and explicit dtName)', () => {
    const offlineDocker = interpreter.interpret({
      schemaVersion: '0.1-alpha',
      metadata: { dtId: 'offline-dt' },
      assets: {
        lifecycle: { execute: ['/bin/sh', '-c', 'echo ok'] },
      },
      infrastructure: {
        platform: 'DOCKER',
        mode: 'ONE_OFF',
        runtimeImage: 'alpine:3.21',
      },
    });
    expect(offlineDocker.stagedArtifacts).toEqual([]);
    expect(offlineDocker.runtimeConnections).toEqual([]);
    expect(offlineDocker.compute.timeouts).toEqual({
      stagingTimeoutSec: 300,
      maxRuntimeSec: 0,
      saveTimeoutSec: 120,
      terminateTimeoutSec: 60,
    });

    const gitlabDefault = interpreter.interpret(`
schemaVersion: "0.1-alpha"
metadata:
  dtId: incubator-gitlab
assets: {}
infrastructure:
  platform: GITLAB_CI
  mode: ONE_OFF
  timeouts:
    maxRuntimeSec: 900
`);
    expect(gitlabDefault.compute.gitlabOptions).toEqual({
      dtName: 'incubator-gitlab',
      ref: undefined,
      runnerTag: undefined,
    });

    const gitlabExplicit = interpreter.interpret({
      schemaVersion: '0.1-alpha',
      metadata: { dtId: 'my-id' },
      assets: {},
      infrastructure: {
        platform: 'GITLAB_CI',
        mode: 'ONE_OFF',
        options: {
          dtName: 'custom-trigger-name',
          ref: 'dev',
          runnerTag: 'gpu',
        },
        timeouts: { maxRuntimeSec: 600 },
      },
    });
    expect(gitlabExplicit.compute.gitlabOptions).toEqual({
      dtName: 'custom-trigger-name',
      ref: 'dev',
      runnerTag: 'gpu',
    });
  });

  it('rejects multi-doc YAML, malformed YAML, empty docs, and unsupported schemaVersion', () => {
    expectValidationFailure(
      () =>
        interpreter.interpret(
          '---\nschemaVersion: "0.1-alpha"\n---\nschemaVersion: "0.1-alpha"\n',
        ),
      'invalid_document_count',
    );
    expectValidationFailure(
      () => interpreter.interpret('schemaVersion: [unclosed'),
      'malformed_yaml',
    );
    expectValidationFailure(
      () => interpreter.interpret(''),
      'invalid_document_count',
    );
    expectValidationFailure(
      () => interpreter.interpret({ schemaVersion: 'v1alpha1' }),
      'unsupported_schema_version',
    );
  });

  it('strictly rejects legacy fields (apiVersion, targetId, networkZones, viaService, libms)', () => {
    expect(() =>
      interpreter.interpret({
        schemaVersion: '0.1-alpha',
        apiVersion: 'dtaas.execution/v1alpha1',
        metadata: { dtId: 'legacy' },
        assets: {},
        infrastructure: {
          platform: 'GITLAB_CI',
          mode: 'ONE_OFF',
          timeouts: { maxRuntimeSec: 60 },
        },
      }),
    ).toThrow(ConfigurationValidationError);

    expect(() =>
      interpreter.interpret({
        schemaVersion: '0.1-alpha',
        metadata: { dtId: 'legacy-pt' },
        assets: {},
        infrastructure: {
          platform: 'DOCKER',
          mode: 'ONE_OFF',
          runtimeImage: 'alpine:3.21',
          targetId: 'old-target',
        },
      }),
    ).toThrow(ConfigurationValidationError);

    expect(() =>
      interpreter.interpret({
        schemaVersion: '0.1-alpha',
        metadata: { dtId: 'legacy-via' },
        assets: { lifecycle: { execute: ['echo'] } },
        infrastructure: {
          platform: 'DOCKER',
          mode: 'ONE_OFF',
          runtimeImage: 'alpine:3.21',
        },
        physicalTwins: [
          {
            alias: 'pt1',
            protocol: 'mqtt',
            endpoint: 'mqtt://broker:1883',
            viaService: 'broker',
          },
        ],
      }),
    ).toThrow(ConfigurationValidationError);

    expect(() =>
      interpreter.interpret({
        schemaVersion: '0.1-alpha',
        metadata: { dtId: 'legacy-libms' },
        assets: {
          lifecycle: { execute: ['echo'] },
          items: [
            {
              name: 'a',
              assetType: 'dt',
              mode: 'stage',
              mountPath: '/dt',
              store: { type: 'libms', uri: 'libms://a' },
            },
          ],
        },
        infrastructure: {
          platform: 'DOCKER',
          mode: 'ONE_OFF',
          runtimeImage: 'alpine:3.21',
        },
      }),
    ).toThrow(ConfigurationValidationError);
  });

  it('enforces all cross-field invariants (FR3)', () => {
    const baseDocker = () => ({
      schemaVersion: '0.1-alpha',
      metadata: { dtId: 'test-dt' },
      assets: {
        lifecycle: { execute: ['/bin/sh', '/dt/run.sh'] },
        items: [] as Record<string, unknown>[],
      },
      infrastructure: {
        platform: 'DOCKER',
        mode: 'ONE_OFF',
        runtimeImage: 'alpine:3.21',
      } as Record<string, unknown>,
    });

    // Duplicate item names
    const dupNames = baseDocker();
    dupNames.assets.items = [
      {
        name: 'same',
        assetType: 'dt',
        mode: 'stage',
        mountPath: '/dt/a',
        store: { type: 'inline', files: { 'a.sh': 'echo 1' } },
      },
      {
        name: 'same',
        assetType: 'data',
        mode: 'stage',
        mountPath: '/dt/b',
        store: { type: 'inline', files: { 'b.txt': 'hi' } },
      },
    ];
    expectValidationFailure(
      () => interpreter.interpret(dupNames),
      'duplicate_asset_name',
    );

    // Duplicate runtime aliases
    const dupAlias = baseDocker();
    dupAlias.assets.items = [
      {
        name: 'd1',
        alias: 'shared',
        assetType: 'data',
        mode: 'link',
        store: { type: 's3', uri: 's3://b/1' },
      },
      {
        name: 'd2',
        alias: 'shared',
        assetType: 'data',
        mode: 'link',
        store: { type: 's3', uri: 's3://b/2' },
      },
    ];
    expectValidationFailure(
      () => interpreter.interpret(dupAlias),
      'duplicate_runtime_alias',
    );

    // Missing mountPath on stage & forbidden mountPath on link
    const missingMount = baseDocker();
    missingMount.assets.items = [
      {
        name: 'a',
        assetType: 'dt',
        mode: 'stage',
        store: { type: 'inline', files: { 'a.sh': 'x' } },
      },
    ];
    expectValidationFailure(
      () => interpreter.interpret(missingMount),
      'missing_mount_path',
    );

    const unsafeMount = baseDocker();
    unsafeMount.assets.items = [
      {
        name: 'a',
        assetType: 'dt',
        mode: 'stage',
        mountPath: '/dt/../etc',
        store: { type: 'inline', files: { 'a.sh': 'x' } },
      },
    ];
    expectValidationFailure(
      () => interpreter.interpret(unsafeMount),
      'invalid_mount_path',
    );

    const linkMount = baseDocker();
    linkMount.assets.items = [
      {
        name: 'a',
        assetType: 'data',
        mode: 'link',
        mountPath: '/dt/a',
        store: { type: 's3', uri: 's3://b/1' },
      },
    ];
    expectValidationFailure(
      () => interpreter.interpret(linkMount),
      'forbidden_mount_path',
    );

    // Unsupported stage/link store combos & non-https git uri
    const s3Stage = baseDocker();
    s3Stage.assets.items = [
      {
        name: 'a',
        assetType: 'data',
        mode: 'stage',
        mountPath: '/dt/a',
        store: { type: 's3', uri: 's3://b/1' },
      },
    ];
    expectValidationFailure(
      () => interpreter.interpret(s3Stage),
      'unsupported_stage_store',
    );

    const inlineLink = baseDocker();
    inlineLink.assets.items = [
      {
        name: 'a',
        assetType: 'data',
        mode: 'link',
        store: { type: 'inline', files: { 'a.txt': 'x' } },
      },
    ];
    expectValidationFailure(
      () => interpreter.interpret(inlineLink),
      'invalid_link_store',
    );

    const httpGit = baseDocker();
    httpGit.assets.items = [
      {
        name: 'a',
        assetType: 'dt',
        mode: 'stage',
        mountPath: '/dt',
        store: { type: 'git', uri: 'http://gitlab.example.org/a.git' },
      },
    ];
    expectValidationFailure(
      () => interpreter.interpret(httpGit),
      'invalid_git_uri',
    );

    // DOCKER missing runtimeImage / execute
    const noImg = baseDocker();
    delete noImg.infrastructure.runtimeImage;
    expectValidationFailure(
      () => interpreter.interpret(noImg),
      'missing_runtime_image',
    );

    const noExec = baseDocker();
    delete (noExec.assets as Record<string, unknown>).lifecycle;
    expectValidationFailure(
      () => interpreter.interpret(noExec),
      'missing_execute_lifecycle',
    );

    // GITLAB_CI continuous / unbounded maxRuntimeSec / imagePullCredentialRef
    expectValidationFailure(
      () =>
        interpreter.interpret({
          schemaVersion: '0.1-alpha',
          metadata: { dtId: 'gl' },
          assets: {},
          infrastructure: {
            platform: 'GITLAB_CI',
            mode: 'CONTINUOUS',
            timeouts: { maxRuntimeSec: 60 },
          },
        }),
      'unsupported_gitlab_mode',
    );
    expectValidationFailure(
      () =>
        interpreter.interpret({
          schemaVersion: '0.1-alpha',
          metadata: { dtId: 'gl' },
          assets: {},
          infrastructure: {
            platform: 'GITLAB_CI',
            mode: 'ONE_OFF',
            timeouts: { maxRuntimeSec: 0 },
          },
        }),
      'invalid_gitlab_timeout',
    );
    expectValidationFailure(
      () =>
        interpreter.interpret({
          schemaVersion: '0.1-alpha',
          metadata: { dtId: 'gl' },
          assets: {},
          infrastructure: {
            platform: 'GITLAB_CI',
            mode: 'ONE_OFF',
            imagePullCredentialRef: { scope: 'user', name: 'reg' },
            timeouts: { maxRuntimeSec: 120 },
          },
        }),
      'unsupported_gitlab_image_pull',
    );

    // Conflicting computeProvider and computeProviderId
    const bothPins = baseDocker();
    bothPins.infrastructure.computeProvider = { scope: 'user', name: 'd1' };
    bothPins.infrastructure.computeProviderId =
      '0194b8c2-7d3a-7f10-9c21-8e2a4b5c6d7e';
    expectValidationFailure(
      () => interpreter.interpret(bothPins),
      'conflicting_provider_pin',
    );
  });

  it('publishes valid JSON Schema for OpenAPI (NF14)', () => {
    const schema = interpreter.inputJsonSchema();
    expect(schema).toMatchObject({
      type: 'object',
      properties: {
        schemaVersion: { const: '0.1-alpha' },
        metadata: { type: 'object' },
        assets: { type: 'object' },
        infrastructure: { type: 'object' },
      },
    });
  });

  it('supports adding an alternative schemaVersion parser without modifying core (NF20)', () => {
    const customParser: IDtConfigSchemaParser = {
      schemaVersion: '0.2-custom',
      parse: (decoded) =>
        ({
          schemaVersion: '0.2-custom',
          metadata: {
            dtId: String(decoded.name ?? 'custom'),
            version: '0.2.0',
          },
          stagedArtifacts: [],
          runtimeConnections: [],
          runtimeParameters: {},
          compute: {
            platform: 'DOCKER',
            mode: 'ONE_OFF',
            runtimeImage: 'alpine:3.21',
            timeouts: {
              stagingTimeoutSec: 300,
              maxRuntimeSec: 0,
              saveTimeoutSec: 120,
              terminateTimeoutSec: 60,
            },
          },
          lifecycleCommands: { execute: ['echo', 'custom'] },
          rawDocument: decoded,
        }) satisfies NormalizedDtConfig,
      jsonSchema: () => ({
        type: 'object',
        properties: { schemaVersion: { const: '0.2-custom' } },
      }),
    };

    const multi = new DtConfigurationInterpreter([customParser]);
    const parsed = multi.interpret({
      schemaVersion: '0.2-custom',
      name: 'ext-dt',
    });
    expect(parsed.metadata.dtId).toBe('ext-dt');
    expect(multi.inputJsonSchema()).toEqual({
      type: 'object',
      properties: { schemaVersion: { const: '0.2-custom' } },
    });
  });
});

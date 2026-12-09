import { describe, expect, it } from '@jest/globals';
import {
  ASSET_V1ALPHA1_SCHEMA,
  ConfigurationValidationError,
  DtConfigurationInterpreter,
  EXTERNAL_SERVICE_V1ALPHA1_SCHEMA,
  getLinkedAssets,
  getStagedAssets,
  INFRASTRUCTURE_V1ALPHA1_SCHEMA,
  MANIFEST_V1ALPHA1_SCHEMA,
  PHYSICAL_TWIN_V1ALPHA1_SCHEMA,
  requiresNetworkEgress,
} from '../../../src/dt-configuration/index.js';

const minimalManifest = {
  schema: MANIFEST_V1ALPHA1_SCHEMA,
  id: 'msd',
  mode: 'one_off',
  lifecycle: { execute: ['./lifecycle/execute'] },
};

const minimalInfra = {
  schema: INFRASTRUCTURE_V1ALPHA1_SCHEMA,
  image: 'alpine:3.21',
};

describe('DtConfigurationInterpreter (dtaas/dt/*/v1alpha1)', () => {
  const interpreter = new DtConfigurationInterpreter();

  it('interprets a minimal multi-document YAML stream with comments and empty separators', () => {
    const yaml = `
# leading comment
---
schema: dtaas/dt/manifest/v1alpha1
id: pendulum
mode: one_off
lifecycle:
  execute: ["python3", "/app/run.py"]
---
# empty doc separator below
---
schema: dtaas/dt/infrastructure/v1alpha1
image: myorg/pendulum:1.0
`;
    const cfg = interpreter.interpret(yaml);
    expect(cfg.manifest).toEqual({
      id: 'pendulum',
      version: null,
      mode: 'one_off',
      lifecycle: { execute: ['python3', '/app/run.py'] },
    });
    expect(cfg.manifest.workingDir).toBeUndefined();
    expect(cfg.infrastructure.image).toBe('myorg/pendulum:1.0');
    expect(cfg.infrastructure.timeouts).toEqual({
      stagingSec: 300,
      saveSec: 120,
      terminateSec: 60,
    });
    expect(cfg.assets).toEqual([]);
    expect(cfg.externalServices).toEqual([]);
    expect(cfg.physicalTwins).toEqual([]);
    expect(requiresNetworkEgress(cfg)).toBe(false);
  });

  it('interprets a JSON array containing all five part types, via references, and per-asset parameters', () => {
    const cfg = interpreter.interpret([
      {
        ...minimalManifest,
        version: '2.0.0',
        workingDir: '/dt',
        parameters: { horizon: 100 },
      },
      {
        schema: ASSET_V1ALPHA1_SCHEMA,
        name: 'fmu-1',
        mode: 'stage',
        targetPath: '/models/fmu1.fmu',
        source: {
          type: 'git',
          uri: 'https://gitlab.example.org/dt/repo.git',
          branch: 'main',
          subpath: 'models/fmu1.fmu',
          credentialRef: { scope: 'user', name: 'git-pat' },
        },
        parameters: { c2: 1.5 },
      },
      {
        schema: ASSET_V1ALPHA1_SCHEMA,
        name: 's3-data',
        mode: 'link',
        source: {
          type: 's3',
          uri: 's3://bucket/path/',
          credentialRef: { scope: 'user', name: 's3-key' },
        },
      },
      {
        schema: EXTERNAL_SERVICE_V1ALPHA1_SCHEMA,
        name: 'lab-mqtt',
        endpoint: 'mqtt://broker.example.org:1883',
        config: { qos: 1 },
      },
      {
        schema: PHYSICAL_TWIN_V1ALPHA1_SCHEMA,
        name: 'beam-01',
        connections: [
          {
            via: 'lab-mqtt',
            config: { topics: ['cpsens/1/data'] },
          },
          {
            endpoint: 'opc.tcp://plc.example.org:4840',
            credentialRef: { scope: 'user', name: 'plc-auth' },
          },
        ],
        parameters: { samplingHz: 256 },
      },
      {
        ...minimalInfra,
        provider: { scope: 'platform', name: 'platform-docker' },
        os: 'linux',
        arch: 'amd64',
        resources: { cpuCores: 2, memoryMb: 512, pidsLimit: 128, gpuCount: 1 },
        timeouts: {
          stagingSec: 60,
          maxRuntimeSec: 300,
          saveSec: 30,
          terminateSec: 15,
        },
      },
    ]);

    expect(cfg.manifest.version).toBe('2.0.0');
    expect(cfg.manifest.workingDir).toBe('/dt');
    expect(getStagedAssets(cfg)).toHaveLength(1);
    expect(getLinkedAssets(cfg)).toHaveLength(1);
    expect(cfg.externalServices).toHaveLength(1);
    expect(cfg.physicalTwins).toHaveLength(1);
    expect(requiresNetworkEgress(cfg)).toBe(true);
  });

  it('rejects single non-array JSON objects and empty inputs', () => {
    expect(() =>
      interpreter.interpret(minimalManifest as unknown as readonly unknown[]),
    ).toThrow(ConfigurationValidationError);
    expect(() => interpreter.interpret([])).toThrow(
      ConfigurationValidationError,
    );
    expect(() => interpreter.interpret('   \n---\n# only comment')).toThrow(
      ConfigurationValidationError,
    );
  });

  it('rejects missing or duplicate singletons and duplicate names with document-indexed paths', () => {
    try {
      interpreter.interpret([
        minimalManifest,
        minimalManifest,
        minimalInfra,
        {
          schema: EXTERNAL_SERVICE_V1ALPHA1_SCHEMA,
          name: 'dup',
          endpoint: 'https://a.example.org',
        },
        {
          schema: EXTERNAL_SERVICE_V1ALPHA1_SCHEMA,
          name: 'dup',
          endpoint: 'https://b.example.org',
        },
      ]);
      throw new Error('expected failure');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigurationValidationError);
      const issues = (err as ConfigurationValidationError).issues;
      expect(issues.map((i) => `${i.path}:${i.code}`)).toEqual(
        expect.arrayContaining([
          'documents[1]:duplicate_singleton',
          'documents[4].name:duplicate_name',
        ]),
      );
    }

    expect(() => interpreter.interpret([minimalManifest])).toThrow(
      ConfigurationValidationError,
    );
  });

  it('rejects ambiguous git selectors, non-https git uris, bare "/" targetPath, and inline traversal', () => {
    try {
      interpreter.interpret([
        minimalManifest,
        minimalInfra,
        {
          schema: ASSET_V1ALPHA1_SCHEMA,
          name: 'bad-git',
          mode: 'stage',
          targetPath: '/',
          source: {
            type: 'git',
            uri: 'http://insecure.example.org/repo.git',
            branch: 'main',
            tag: 'v1.0.0',
          },
        },
        {
          schema: ASSET_V1ALPHA1_SCHEMA,
          name: 'bad-inline',
          mode: 'stage',
          targetPath: '/dt',
          source: {
            type: 'inline',
            files: { '../escape.sh': 'echo nope' },
          },
        },
      ]);
      throw new Error('expected failure');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigurationValidationError);
      const paths = (err as ConfigurationValidationError).issues.map(
        (i) => i.path,
      );
      expect(paths).toContain('documents[2].targetPath');
      expect(paths).toContain('documents[2].source.uri');
      expect(paths).toContain('documents[2].source');
      expect(paths).toContain('documents[3].source.files.../escape.sh');
    }
  });

  it('rejects embedded credentials in asset, external-service and physical-twin URIs without echoing them', () => {
    try {
      interpreter.interpret([
        minimalManifest,
        minimalInfra,
        {
          schema: ASSET_V1ALPHA1_SCHEMA,
          name: 'staged-git',
          mode: 'stage',
          targetPath: '/dt',
          source: {
            type: 'git',
            uri: 'https://ci:glpat-SECRET@gitlab.example.org/dt/repo.git',
          },
        },
        {
          schema: ASSET_V1ALPHA1_SCHEMA,
          name: 'linked-http',
          mode: 'link',
          source: {
            type: 'http',
            uri: 'https://user:SECRET@files.example.org/data.csv',
          },
        },
        {
          schema: ASSET_V1ALPHA1_SCHEMA,
          name: 'linked-s3',
          mode: 'link',
          source: { type: 's3', uri: 's3://AKIA:SECRET@bucket/data.csv' },
        },
        {
          schema: EXTERNAL_SERVICE_V1ALPHA1_SCHEMA,
          name: 'broker',
          endpoint: 'mqtt://dt:SECRET@broker.example.org:1883',
        },
        {
          schema: PHYSICAL_TWIN_V1ALPHA1_SCHEMA,
          name: 'robot',
          connections: [{ endpoint: 'opc.tcp://op:SECRET@robot.lab:4840' }],
        },
      ]);
      throw new Error('expected failure');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigurationValidationError);
      const issues = (err as ConfigurationValidationError).issues;
      expect(issues.map((i) => i.path)).toEqual([
        'documents[2].source.uri',
        'documents[3].source.uri',
        'documents[4].source.uri',
        'documents[5].endpoint',
        'documents[6].connections.0.endpoint',
      ]);
      expect(issues.every((i) => /embedded credentials/.test(i.message))).toBe(
        true,
      );
      expect(JSON.stringify(issues)).not.toContain('SECRET');
    }
  });

  it('rejects dangling physical-twin via references, credentialRef on via, and empty physical-twin', () => {
    try {
      interpreter.interpret([
        minimalManifest,
        minimalInfra,
        {
          schema: PHYSICAL_TWIN_V1ALPHA1_SCHEMA,
          name: 'dangling-pt',
          connections: [{ via: 'missing-broker' }],
        },
        {
          schema: PHYSICAL_TWIN_V1ALPHA1_SCHEMA,
          name: 'empty-pt',
        },
        {
          schema: PHYSICAL_TWIN_V1ALPHA1_SCHEMA,
          name: 'bad-via-cred',
          connections: [
            {
              via: 'missing-broker',
              credentialRef: { scope: 'user', name: 'secret' },
            },
          ],
        },
      ]);
      throw new Error('expected failure');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigurationValidationError);
      const issues = (err as ConfigurationValidationError).issues;
      expect(issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: 'documents[2].connections.0.via',
            code: 'unresolved_external_service',
          }),
          expect.objectContaining({ path: 'documents[3]' }),
          expect.objectContaining({
            path: 'documents[4].connections.0.credentialRef',
          }),
        ]),
      );
    }
  });

  it('rejects unknown schema URI, provider id pin, and maxRuntimeSec: 0', () => {
    expect(() =>
      interpreter.interpret([
        minimalManifest,
        {
          ...minimalInfra,
          provider: { id: '00000000-0000-7000-8000-000000000001' },
          timeouts: { maxRuntimeSec: 0 },
        },
        { schema: 'dtaas/dt/unknown/v9' },
      ]),
    ).toThrow(ConfigurationValidationError);
  });

  it('exports a JSON Schema array discriminated by schema', () => {
    const schema = interpreter.inputJsonSchema();
    expect(schema.type).toBe('array');
    expect(schema.minItems).toBe(2);
    const items = schema.items as {
      oneOf: unknown[];
      discriminator: { propertyName: string };
    };
    expect(items.oneOf).toHaveLength(5);
    expect(items.discriminator).toEqual({ propertyName: 'schema' });
  });
});

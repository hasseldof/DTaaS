import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ConfigService from '../../../src/config/config.service.js';

const MANAGED_ENV_PREFIX = 'EXECUTION_MANAGER_';

describe('ConfigService', () => {
  const savedEnv = { ...process.env };
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'execms-cfg-'));
    for (const key of Object.keys(process.env)) {
      if (key.startsWith(MANAGED_ENV_PREFIX)) {
        delete process.env[key];
      }
    }
    delete process.env.NODE_ENV;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('loads valid YAML settings with defaults and normalizes routePrefix', () => {
    const cfgPath = path.join(tempDir, 'config.yaml');
    writeFileSync(
      cfgPath,
      [
        'server:',
        '  routePrefix: /',
        'auth:',
        '  mode: oidc',
        '  issuerUrl: https://keycloak.example.org/realms/dtaas',
        '  audience: execution-manager',
        'mqtt:',
        '  enabled: false',
      ].join('\n'),
      'utf8',
    );

    const service = new ConfigService(cfgPath);
    expect(service.getServer()).toEqual({
      hostname: '127.0.0.1',
      port: 4004,
      routePrefix: '',
    });
    expect(service.getAuth()).toMatchObject({
      mode: 'oidc',
      issuerUrl: 'https://keycloak.example.org/realms/dtaas',
      audience: 'execution-manager',
      clockSkewSec: 15,
      jwksCooldownSec: 30,
    });
    expect(service.getExecutions().actionHeartbeatSec).toBe(15);
  });

  it('derives 3 logical DB URLs from EXECUTION_MANAGER_DATABASE_URL unless overridden', () => {
    process.env.EXECUTION_MANAGER_AUTH_MODE = 'dev';
    process.env.EXECUTION_MANAGER_MQTT_ENABLED = 'false';
    process.env.EXECUTION_MANAGER_DATABASE_URL =
      'postgres://em:pw@db.internal:5432/unused';
    process.env.EXECUTION_MANAGER_DB_PROVIDERS_URL =
      'postgres://em:pw@providers-db:5432/custom_providers';

    const service = new ConfigService();
    expect(service.getDatabase()).toMatchObject({
      executionsUrl: 'postgres://em:pw@db.internal:5432/execms_executions',
      credentialsUrl: 'postgres://em:pw@db.internal:5432/execms_credentials',
      providersUrl: 'postgres://em:pw@providers-db:5432/custom_providers',
    });
  });

  it('fails closed when oidc mode omits issuerUrl or audience', () => {
    process.env.EXECUTION_MANAGER_AUTH_MODE = 'oidc';
    process.env.EXECUTION_MANAGER_MQTT_ENABLED = 'false';

    expect(() => new ConfigService()).toThrow('auth.issuerUrl');
  });

  it('refuses auth.mode=dev when NODE_ENV=production', () => {
    process.env.NODE_ENV = 'production';
    process.env.EXECUTION_MANAGER_AUTH_MODE = 'dev';
    process.env.EXECUTION_MANAGER_MQTT_ENABLED = 'false';

    expect(() => new ConfigService()).toThrow(
      'forbidden when NODE_ENV=production',
    );
  });

  it('rejects embedded credentials in mqtt.url and dots in mqtt.topicPrefix', () => {
    process.env.EXECUTION_MANAGER_AUTH_MODE = 'dev';
    process.env.EXECUTION_MANAGER_MQTT_ENABLED = 'true';
    process.env.EXECUTION_MANAGER_MQTT_URL = 'mqtt://user:pass@localhost:1883';
    process.env.EXECUTION_MANAGER_MQTT_TOPIC_PREFIX = 'bad.prefix/topic';

    expect(() => new ConfigService()).toThrow('embedded credentials');
  });

  it('fails fast when an explicit config file path does not exist', () => {
    const missingPath = path.join(tempDir, 'does-not-exist.yaml');
    expect(() => new ConfigService(missingPath)).toThrow(/ENOENT/i);
  });

  it('rejects unknown YAML keys at root, section, and nested openbao levels', () => {
    const rootTypo = path.join(tempDir, 'root-typo.yaml');
    writeFileSync(
      rootTypo,
      'unknownSection:\n  foo: bar\nauth:\n  mode: dev\nmqtt:\n  enabled: false\n',
      'utf8',
    );
    expect(() => new ConfigService(rootTypo)).toThrow(/unrecognized/i);

    const sectionTypo = path.join(tempDir, 'section-typo.yaml');
    writeFileSync(
      sectionTypo,
      'auth:\n  mode: oidc\n  issuer: https://typo.example.org\n  audience: em\nmqtt:\n  enabled: false\n',
      'utf8',
    );
    expect(() => new ConfigService(sectionTypo)).toThrow(/unrecognized/i);

    const nestedTypo = path.join(tempDir, 'nested-typo.yaml');
    writeFileSync(
      nestedTypo,
      'auth:\n  mode: dev\nmqtt:\n  enabled: false\ncredentials:\n  openbao:\n    bogusKey: 1\n',
      'utf8',
    );
    expect(() => new ConfigService(nestedTypo)).toThrow(/unrecognized/i);
  });

  it('rejects multi-document YAML and invalid boolean env vars', () => {
    const multiDoc = path.join(tempDir, 'multi.yaml');
    writeFileSync(
      multiDoc,
      'auth:\n  mode: dev\n---\nmqtt:\n  enabled: false\n',
      'utf8',
    );
    expect(() => new ConfigService(multiDoc)).toThrow(/single YAML document/i);

    process.env.EXECUTION_MANAGER_AUTH_MODE = 'dev';
    process.env.EXECUTION_MANAGER_MQTT_ENABLED = 'maybe';
    expect(() => new ConfigService()).toThrow(/Invalid boolean value/i);
  });

  it('applies nested OpenBao and boolean environment overrides over YAML', () => {
    const cfgPath = path.join(tempDir, 'base.yaml');
    writeFileSync(
      cfgPath,
      'auth:\n  mode: dev\ndatabase:\n  autoMigrate: true\ncredentials:\n  openbao:\n    mountPath: kv\nmqtt:\n  enabled: false\n',
      'utf8',
    );
    process.env.EXECUTION_MANAGER_DB_AUTO_MIGRATE = 'false';
    process.env.EXECUTION_MANAGER_OPENBAO_URL = 'http://openbao.local:8200';
    process.env.EXECUTION_MANAGER_OPENBAO_TIMEOUT_MS = '9000';

    const service = new ConfigService(cfgPath);
    expect(service.getDatabase().autoMigrate).toBe(false);
    expect(service.getCredentials().openbao).toMatchObject({
      url: 'http://openbao.local:8200',
      mountPath: 'kv',
      timeoutMs: 9000,
    });
  });
});

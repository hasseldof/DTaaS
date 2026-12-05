import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { Pool } from 'pg';
import type { IConfig } from '../../../src/config/config.interface.js';
import type { SecretPayload } from '../../../src/credentials/index.js';
import { runMigrations } from '../../../src/database/migration.runner.js';

export const RUN_LIVE = process.env.RUN_LIVE_INTEGRATION === '1';

export const LIVE_PG_BASE_URL =
  process.env.LIVE_PG_BASE_URL ??
  'postgresql://execms:execms_poc_pass@127.0.0.1:15433';
export const LIVE_OPENBAO_URL =
  process.env.LIVE_OPENBAO_URL ?? 'http://127.0.0.1:18200';
export const LIVE_MQTT_URL =
  process.env.LIVE_MQTT_URL ?? 'mqtt://127.0.0.1:11883';
export const LIVE_DOCKER_PROXY_URL =
  process.env.LIVE_DOCKER_PROXY_URL ?? 'http://127.0.0.1:12375';
export const LIVE_DOCKER_TLS_URL =
  process.env.LIVE_DOCKER_TLS_URL ?? 'https://127.0.0.1:12376';
export const LIVE_STUBS_HTTP_URL =
  process.env.LIVE_STUBS_HTTP_URL ?? 'http://127.0.0.1:18090';
export const LIVE_STUBS_HTTPS_URL =
  process.env.LIVE_STUBS_HTTPS_URL ?? 'https://127.0.0.1:18443';

export interface LiveOpenBaoAuth {
  readonly roleId: string;
  readonly secretId: string;
}

export interface LiveTlsCertMaterial {
  readonly ca: string;
  readonly caBundle: string;
  readonly clientCert: string;
  readonly clientKey: string;
}

export function readComposeContainerFile(
  service: string,
  filePath: string,
): string {
  return execFileSync(
    'docker',
    [
      'compose',
      '-f',
      'poc/compose.poc.yml',
      'exec',
      '-T',
      service,
      'cat',
      filePath,
    ],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
    },
  );
}

export function getLiveOpenBaoAuth(): LiveOpenBaoAuth {
  return {
    roleId: readComposeContainerFile(
      'execution-manager',
      '/openbao-auth/role_id',
    ).trim(),
    secretId: readComposeContainerFile(
      'execution-manager',
      '/openbao-auth/secret_id',
    ).trim(),
  };
}

export function getLiveTlsMaterial(): LiveTlsCertMaterial {
  return {
    ca: readComposeContainerFile('execution-manager', '/certs/ca.crt'),
    caBundle: readComposeContainerFile(
      'execution-manager',
      '/certs/ca-bundle.crt',
    ),
    clientCert: readComposeContainerFile(
      'execution-manager',
      '/certs/client.crt',
    ),
    clientKey: readComposeContainerFile(
      'execution-manager',
      '/certs/client.key',
    ),
  };
}

export function getLiveDockerTlsCredential(): SecretPayload {
  const tls = getLiveTlsMaterial();
  return {
    kind: 'tls_client_cert',
    ca: tls.ca,
    cert: tls.clientCert,
    key: tls.clientKey,
  };
}

export async function createIsolatedTestDatabase(
  dbName: string,
  migrationContext: 'executions' | 'credentials' | 'providers',
): Promise<Pool> {
  if (!/^[a-z0-9_]+$/.test(dbName)) {
    throw new Error(`Invalid test database name: ${dbName}`);
  }
  const adminPool = new Pool({
    connectionString: `${LIVE_PG_BASE_URL}/postgres`,
  });
  try {
    await adminPool.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [dbName],
    );
    await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}"`);
    await adminPool.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await adminPool.end();
  }

  const pool = new Pool({
    connectionString: `${LIVE_PG_BASE_URL}/${dbName}`,
    max: 10,
  });
  await runMigrations(
    pool,
    path.resolve(process.cwd(), 'migrations', migrationContext),
    4_900_000 + Math.floor(Math.random() * 10_000),
  );
  return pool;
}

export async function dropTestDatabase(
  dbName: string,
  pool?: Pool,
): Promise<void> {
  if (pool) {
    await pool.end();
  }
  const adminPool = new Pool({
    connectionString: `${LIVE_PG_BASE_URL}/postgres`,
  });
  try {
    await adminPool.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [dbName],
    );
    await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  } finally {
    await adminPool.end();
  }
}

export function createIntegrationConfig(
  overrides: {
    executionsUrl?: string;
    credentialsUrl?: string;
    providersUrl?: string;
    actionHeartbeatSec?: number;
    observeTimeoutSec?: number;
    topicPrefix?: string;
  } = {},
): IConfig {
  return {
    getAll: () => {
      throw new Error('Not used in integration test');
    },
    getServer: () => ({
      hostname: '127.0.0.1',
      port: 4004,
      routePrefix: 'execution-manager',
    }),
    getDatabase: () => ({
      executionsUrl: overrides.executionsUrl,
      credentialsUrl: overrides.credentialsUrl,
      providersUrl: overrides.providersUrl,
      autoMigrate: true,
      poolMax: 10,
    }),
    getAuth: () => ({
      mode: 'dev',
      clockSkewSec: 15,
      jwksCooldownSec: 5,
      devSub: 'alice',
    }),
    getCredentials: () => ({
      storeKind: 'openbao',
      openbao: {
        url: LIVE_OPENBAO_URL,
        mountPath: 'secret',
        timeoutMs: 5000,
      },
      orphanGrantGraceSec: 60,
      orphanGrantPollSec: 15,
      deleteMarkerTtlSec: 30,
    }),
    getProviderRegistry: () => ({
      deleteMarkerTtlSec: 30,
    }),
    getExecutions: () => ({
      startDeadlineSec: 60,
      observeIntervalSec: 1,
      observeTimeoutSec: overrides.observeTimeoutSec ?? 10,
      abortGraceSec: 10,
      tickerIntervalMs: 500,
      dockerDefaultStopTimeoutSec: 5,
      actionHeartbeatSec: overrides.actionHeartbeatSec ?? 10,
      gitlabClockSkewSec: 30,
    }),
    getAssets: () => ({
      maxFiles: 2000,
      maxTotalBytes: 104_857_600,
      gitTimeoutMs: 30_000,
    }),
    getMqtt: () => ({
      enabled: true,
      url: LIVE_MQTT_URL,
      username: 'dtaas_execution_manager',
      password: 'em-poc-mqtt-pass',
      clientIdPrefix: 'int_em',
      topicPrefix: overrides.topicPrefix ?? 'dtaas/em-int',
      eventMaxAgeSec: 86400,
      shutdownTimeoutMs: 2000,
    }),
  };
}

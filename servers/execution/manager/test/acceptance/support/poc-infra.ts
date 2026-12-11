import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { SecretPayload } from '../../../src/credentials/index.js';

export const EM_BASE_URL =
  process.env.ACCEPTANCE_EM_URL ?? 'http://127.0.0.1:18088/execution-manager';
export const KEYCLOAK_BASE_URL =
  process.env.ACCEPTANCE_KEYCLOAK_URL ?? 'http://127.0.0.1:18080';
export const MQTT_BROKER_URL =
  process.env.ACCEPTANCE_MQTT_URL ?? 'mqtt://127.0.0.1:11883';
export const MQTT_USERNAME =
  process.env.ACCEPTANCE_MQTT_USER ?? 'dtaas_execution_manager';
export const MQTT_PASSWORD =
  process.env.ACCEPTANCE_MQTT_PASS ?? 'em-poc-mqtt-pass';
export const MQTT_TOPIC_PREFIX =
  process.env.ACCEPTANCE_MQTT_TOPIC_PREFIX ?? 'dtaas/execution-manager';
export const STUBS_HTTP_URL =
  process.env.ACCEPTANCE_STUBS_URL ?? 'http://127.0.0.1:18090';
// GitLab receives a running job's output about once a minute, and a cancel
// took up to 100 s to end the job.
export const GITLAB_SETTLE_TIMEOUT_MS = 120_000;
export const GITLAB_OUTPUT_TIMEOUT_MS = 75_000;
export const MQTT_NOTIFICATION_TIMEOUT_MS = 30_000;

export const COMPOSE_FILE = path.resolve(
  process.cwd(),
  'poc',
  'compose.poc.yml',
);
export const COMPOSE_NETWORK_CONTROL = 'dtaas-execms-poc_dtaas-em-control';
export const COMPOSE_NETWORK_EDGE = 'dtaas-execms-poc_dtaas-edge';
export const POSTGRES_CONTAINER = 'dtaas-execms-poc-execms-postgres-1';
export const EM_CONTAINER = 'dtaas-execms-poc-execution-manager-1';
export const RABBITMQ_CONTAINER = 'dtaas-execms-poc-rabbitmq-1';
export const DOCKER_TLS_CONTAINER = 'dtaas-execms-poc-docker-remote-tls-1';
export const OPENBAO_CONTAINER = 'dtaas-execms-poc-openbao-1';
export const SOCKET_PROXY_CONTAINER = 'dtaas-execms-poc-docker-socket-proxy-1';
export const TEST_STUBS_CONTAINER = 'dtaas-execms-poc-test-stubs-1';

export interface StubEvent {
  readonly target: string;
  readonly method: string;
  readonly path: string;
  readonly executionId: string | null;
  readonly authHeaderPresent: boolean;
  readonly timestamp: string;
}

export interface KeyedUserAuth {
  readonly token: string;
  readonly sub: string;
  readonly exp: number;
}

let cachedBridgeGateway: string | undefined;

export function runDocker(args: readonly string[]): string {
  return execFileSync('docker', [...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    // NF7 reads whole tables, which outgrow the 1 MiB default.
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

export function getDockerBridgeGateway(): string {
  if (!cachedBridgeGateway) {
    cachedBridgeGateway = runDocker([
      'network',
      'inspect',
      'bridge',
      '--format',
      '{{range .IPAM.Config}}{{.Gateway}}{{end}}',
    ]);
  }
  return cachedBridgeGateway || '172.17.0.1';
}

export function getContainerStubBaseUrl(): string {
  return `http://${getDockerBridgeGateway()}:18090`;
}

export function inspectControlPlaneIp(serviceContainer: string): string {
  return runDocker([
    'inspect',
    '-f',
    `{{with index .NetworkSettings.Networks "${COMPOSE_NETWORK_CONTROL}"}}{{.IPAddress}}{{end}}`,
    serviceContainer,
  ]);
}

export function inspectExecutionContainer(executionId: string): {
  readonly Id: string;
  readonly StartedAt: string;
  readonly Memory: number;
  readonly PidsLimit: number;
  readonly ExitCode: number;
  readonly OOMKilled: boolean;
  readonly Running: boolean;
  readonly CapDrop: readonly string[];
  readonly SecurityOpt: readonly string[];
  readonly User: string;
  readonly IpAddress: string;
} {
  const raw = runDocker(['inspect', `dtaas-exec-${executionId}`]);
  const parsed = JSON.parse(raw) as Array<{
    Id: string;
    State: {
      StartedAt: string;
      ExitCode: number;
      OOMKilled?: boolean;
      Running: boolean;
    };
    Config: { User: string };
    HostConfig: {
      Memory?: number;
      PidsLimit?: number;
      CapDrop?: string[];
      SecurityOpt?: string[];
    };
    NetworkSettings: {
      Networks: Record<string, { IPAddress?: string }>;
    };
  }>;
  const c = parsed[0];
  if (!c) {
    throw new Error(`Container dtaas-exec-${executionId} not found`);
  }
  const firstNet = Object.values(c.NetworkSettings.Networks)[0];
  return {
    Id: c.Id,
    StartedAt: c.State.StartedAt,
    Memory: c.HostConfig.Memory ?? 0,
    PidsLimit: c.HostConfig.PidsLimit ?? 0,
    ExitCode: c.State.ExitCode,
    OOMKilled: Boolean(c.State.OOMKilled),
    Running: c.State.Running,
    CapDrop: c.HostConfig.CapDrop ?? [],
    SecurityOpt: c.HostConfig.SecurityOpt ?? [],
    User: c.Config.User,
    IpAddress: firstNet?.IPAddress ?? '',
  };
}

export function listExecutionContainerIds(executionId: string): string[] {
  const out = runDocker([
    'ps',
    '-a',
    '--filter',
    `label=dtaas.execution-id=${executionId}`,
    '-q',
  ]);
  return out ? out.split(/\r?\n/).filter(Boolean) : [];
}

export function listAllExecutionContainerIds(): string[] {
  const out = runDocker([
    'ps',
    '-a',
    '--filter',
    'label=dtaas.execution-id',
    '-q',
  ]);
  return out ? out.split(/\r?\n/).filter(Boolean) : [];
}

// The scenario timeouts assume the start deadline and Git timeout that
// `stack-up.mjs --test-timeouts` sets, not its 300 s demo deadline.
export function assertPocTestTimeouts(): void {
  const env = runDocker([
    'inspect',
    '-f',
    '{{range .Config.Env}}{{println .}}{{end}}',
    EM_CONTAINER,
  ]);
  const expected = {
    EXECUTION_MANAGER_EXECUTIONS_START_DEADLINE_SEC: '15',
    EXECUTION_MANAGER_ASSETS_GIT_TIMEOUT_MS: '30000',
  };
  for (const [name, value] of Object.entries(expected)) {
    const actual = env.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1];
    if (actual !== value) {
      throw new Error(
        `${EM_CONTAINER} runs with ${name}=${actual ?? '(unset)'}, not ${value}. ` +
          'Restart the stack with: node poc/scripts/stack-up.mjs --test-timeouts',
      );
    }
  }
}

export function listExecutionNetworkIds(executionId: string): string[] {
  const out = runDocker([
    'network',
    'ls',
    '--filter',
    `label=dtaas.execution-id=${executionId}`,
    '-q',
  ]);
  return out ? out.split(/\r?\n/).filter(Boolean) : [];
}

export function getPublishedPorts(containerName: string): string {
  return runDocker(['port', containerName]);
}

export function isSwapLimitEnabled(): boolean {
  return runDocker(['info', '--format', '{{.SwapLimit}}']) === 'true';
}

export function disconnectContainerFromNetwork(
  network: string,
  container: string,
): void {
  try {
    runDocker(['network', 'disconnect', network, container]);
  } catch {
    // ignore if already disconnected
  }
}

export function connectContainerToNetwork(
  network: string,
  container: string,
  aliases: readonly string[] = [],
): void {
  const aliasArgs = aliases.flatMap((alias) => ['--alias', alias]);
  try {
    runDocker(['network', 'connect', ...aliasArgs, network, container]);
  } catch {
    // ignore if already connected
  }
}

export function setDockerTlsBlockDelete(blocked: boolean): void {
  runDocker([
    'exec',
    DOCKER_TLS_CONTAINER,
    'sh',
    '-c',
    blocked ? 'touch /tmp/block-delete' : 'rm -f /tmp/block-delete',
  ]);
}

export function readPocDockerTlsCredential(): SecretPayload {
  const ca = runDocker(['exec', DOCKER_TLS_CONTAINER, 'cat', '/certs/ca.crt']);
  const cert = runDocker([
    'exec',
    DOCKER_TLS_CONTAINER,
    'cat',
    '/certs/client.crt',
  ]);
  const key = runDocker([
    'exec',
    DOCKER_TLS_CONTAINER,
    'cat',
    '/certs/client.key',
  ]);
  return { kind: 'tls_client_cert', ca, cert, key };
}

export function readContainerLogs(containerName: string): string {
  return execFileSync('docker', ['logs', '--tail', '1000', containerName], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function queryPostgresText(dbName: string, sql: string): string {
  return runDocker([
    'exec',
    POSTGRES_CONTAINER,
    'psql',
    '-U',
    'execms',
    '-d',
    dbName,
    '-tAc',
    sql,
  ]);
}

export function createTempDatabase(dbName: string): void {
  const exists = queryPostgresText(
    'postgres',
    `SELECT 1 FROM pg_database WHERE datname = '${dbName}'`,
  );
  if (!exists) {
    queryPostgresText('postgres', `CREATE DATABASE ${dbName} OWNER execms`);
  }
}

export function dropTempDatabase(dbName: string): void {
  try {
    queryPostgresText(
      'postgres',
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`,
    );
    queryPostgresText('postgres', `DROP DATABASE IF EXISTS ${dbName}`);
  } catch {
    // best-effort cleanup
  }
}

export function restartComposeService(service: string): void {
  execFileSync('docker', ['compose', '-f', COMPOSE_FILE, 'restart', service], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export async function waitForHealthReady(
  baseUrl = EM_BASE_URL,
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health/ready`);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/health/ready`);
}

export async function fetchKeycloakToken(
  username: string,
  password: string,
  realm = 'dtaas',
  clientId = 'em-test-client',
): Promise<KeyedUserAuth> {
  const body = new URLSearchParams({
    grant_type: 'password',
    client_id: clientId,
    username,
    password,
  });
  const res = await fetch(
    `${KEYCLOAK_BASE_URL}/realms/${realm}/protocol/openid-connect/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    },
  );
  if (!res.ok) {
    throw new Error(
      `Failed Keycloak token request for ${username}@${realm}: ${res.status} ${await res.text()}`,
    );
  }
  const json = (await res.json()) as { access_token?: string };
  if (!json.access_token) {
    throw new Error(`Missing access_token for ${username}@${realm}`);
  }
  const parts = json.access_token.split('.');
  const claims = JSON.parse(
    Buffer.from(parts[1] ?? '', 'base64url').toString('utf8'),
  ) as { sub?: string; exp?: number };
  if (!claims.sub || typeof claims.exp !== 'number') {
    throw new Error(`Missing sub or exp claim for ${username}@${realm}`);
  }
  return { token: json.access_token, sub: claims.sub, exp: claims.exp };
}

export async function fetchExpiredKeycloakToken(
  username: string,
  password: string,
  clockSkewSec = 2,
): Promise<string> {
  const shortLived = await fetchKeycloakToken(
    username,
    password,
    'dtaas',
    'em-short-lived-client',
  );
  const waitMs = (shortLived.exp + clockSkewSec + 1) * 1000 - Date.now();
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  return shortLived.token;
}

export function makeTamperedJwt(validToken: string): string {
  const parts = validToken.split('.');
  const sig = parts[2] ?? '';
  const flipped = (sig.startsWith('A') ? 'B' : 'A') + sig.slice(1);
  return `${parts[0]}.${parts[1]}.${flipped}`;
}

export async function clearStubEvents(): Promise<void> {
  const res = await fetch(`${STUBS_HTTP_URL}/_stub/events`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    throw new Error(`Failed clearing stub events: ${res.status}`);
  }
}

export async function getStubEvents(): Promise<StubEvent[]> {
  const res = await fetch(`${STUBS_HTTP_URL}/_stub/events`);
  if (!res.ok) {
    throw new Error(`Failed reading stub events: ${res.status}`);
  }
  const data = (await res.json()) as { events: StubEvent[] };
  return data.events;
}

export async function setStubAuthPolicy(
  target: 'git-private' | 'ce' | 'cpt' | 'data',
  token: string | null,
): Promise<void> {
  const res = await fetch(`${STUBS_HTTP_URL}/_stub/auth-policy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target, token }),
  });
  if (!res.ok) {
    throw new Error(`Failed setting stub auth policy: ${res.status}`);
  }
}

export interface LiveGitLabEnv {
  readonly url: string;
  readonly project: string;
  readonly token: string;
  readonly branch: string;
  readonly runnerTag?: string;
}

export function requireLiveGitLabEnv(): LiveGitLabEnv {
  const url = process.env.ACCEPTANCE_GITLAB_URL?.trim();
  const project = process.env.ACCEPTANCE_GITLAB_PROJECT?.trim();
  const token = process.env.ACCEPTANCE_GITLAB_TOKEN?.trim();
  if (!url || !project || !token) {
    throw new Error(
      'Live @gitlab acceptance tests require ACCEPTANCE_GITLAB_URL, ACCEPTANCE_GITLAB_PROJECT, and ACCEPTANCE_GITLAB_TOKEN environment variables',
    );
  }
  const rawRunnerTag = process.env.ACCEPTANCE_GITLAB_RUNNER_TAG;
  const runnerTag =
    rawRunnerTag === undefined ? 'docker' : rawRunnerTag.trim() || undefined;
  return {
    url,
    project,
    token,
    branch: process.env.ACCEPTANCE_GITLAB_BRANCH?.trim() || 'main',
    runnerTag,
  };
}

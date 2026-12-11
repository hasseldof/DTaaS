import { randomBytes } from 'node:crypto';
import { type IWorldOptions, World } from '@cucumber/cucumber';
import mqtt, { type MqttClient } from 'mqtt';
import type {
  ExecutionDetailsDto,
  ExecutionSummaryDto,
} from '../../../src/executions/index.js';
import type { SerializedExecutionEvent } from '../../../src/mqtt/index.js';
import { setGitLabPipelineSearchBlocked } from './gitlab-relay.js';
import {
  COMPOSE_NETWORK_CONTROL,
  DOCKER_TLS_CONTAINER,
  dropTempDatabase,
  EM_BASE_URL,
  fetchKeycloakToken,
  getContainerStubBaseUrl,
  type KeyedUserAuth,
  MQTT_BROKER_URL,
  MQTT_PASSWORD,
  MQTT_TOPIC_PREFIX,
  MQTT_USERNAME,
  runDocker,
  setDockerTlsBlockDelete,
} from './poc-infra.js';

export interface HttpResponseRecord {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly contentType: string;
  readonly bodyText: string;
  readonly json: unknown;
}

export interface ReceivedMqttEvent {
  readonly topic: string;
  readonly event: SerializedExecutionEvent;
}

export class AcceptanceWorld extends World {
  baseUrl = EM_BASE_URL;
  readonly users = new Map<string, KeyedUserAuth>();
  readonly altUsers = new Map<string, KeyedUserAuth>();
  readonly credentialsByUserAndName = new Map<string, string>();
  readonly providersByUserAndName = new Map<string, string>();
  readonly executionsByKey = new Map<string, string>();
  readonly capturedResponses: HttpResponseRecord[] = [];
  readonly registeredSecrets: string[] = [];
  readonly createdExecutionIds: string[] = [];
  readonly createdProviderIds: Array<{ user: string; id: string }> = [];
  readonly createdCredentialIds: Array<{ user: string; id: string }> = [];
  readonly disconnectedLinks: Array<{
    readonly network: string;
    readonly container: string;
    readonly aliases: readonly string[];
  }> = [];
  readonly tempContainers: string[] = [];
  readonly tempDatabases: string[] = [];
  dockerTlsDeleteBlocked = false;
  gitLabSearchBlocked = false;
  // Each scenario registers its resources under its own names, so a resource
  // that an earlier run could not remove never collides with this one.
  private readonly nameSuffix = `-${randomBytes(3).toString('hex')}`;
  private readonly actualNames = new Map<string, string>();
  private readonly gitLabProviderNames = new Set<string>(['gitlab-ci']);

  lastResponse: HttpResponseRecord | undefined;
  lastExecutionId: string | undefined;
  secondExecutionId: string | undefined;
  lastSaveActionId: string | undefined;
  savedExecutionStart: string | undefined;
  outputBeforeProviderRecovery: number | undefined;
  selectedProviderName = 'platform-docker';
  private mqttClient: MqttClient | undefined;
  readonly mqttEvents: ReceivedMqttEvent[] = [];

  constructor(options: IWorldOptions) {
    super(options);
  }

  async ensureUser(username: string): Promise<KeyedUserAuth> {
    const existing = this.users.get(username);
    if (existing) return existing;
    const pass =
      username === 'alice'
        ? 'alice-pass'
        : username === 'bob'
          ? 'bob-pass'
          : `${username}-pass`;
    const auth = await fetchKeycloakToken(username, pass, 'dtaas');
    this.users.set(username, auth);
    return auth;
  }

  async ensureAltUser(username: string): Promise<KeyedUserAuth> {
    const existing = this.altUsers.get(username);
    if (existing) return existing;
    const auth = await fetchKeycloakToken(
      username,
      `${username}-pass`,
      'dtaas-alt',
    );
    this.altUsers.set(username, auth);
    return auth;
  }

  async ensureMqttSubscribed(forceReconnect = false): Promise<void> {
    if (!forceReconnect && this.mqttClient?.connected) return;
    await this.closeMqtt();
    this.mqttClient = mqtt.connect(MQTT_BROKER_URL, {
      username: MQTT_USERNAME,
      password: MQTT_PASSWORD,
      clean: true,
      connectTimeout: 5000,
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('MQTT subscribe connect timed out')),
        6000,
      );
      this.mqttClient!.once('connect', () => {
        clearTimeout(timer);
        this.mqttClient!.subscribe(
          `${MQTT_TOPIC_PREFIX}/personal/#`,
          { qos: 1 },
          (err) => {
            if (err) reject(err);
            else resolve();
          },
        );
      });
      this.mqttClient!.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    this.mqttClient.on('message', (topic, payload) => {
      try {
        const event = JSON.parse(
          payload.toString('utf8'),
        ) as SerializedExecutionEvent;
        this.mqttEvents.push({ topic, event });
      } catch {
        // ignore non-json broker payloads
      }
    });
  }

  async closeMqtt(): Promise<void> {
    if (!this.mqttClient) return;
    const client = this.mqttClient;
    this.mqttClient = undefined;
    await new Promise<void>((resolve) => {
      client.end(true, {}, () => resolve());
    });
  }

  async requestRaw(
    method: string,
    path: string,
    options?: {
      readonly bearerToken?: string;
      readonly body?: unknown;
      readonly contentType?: string;
      readonly baseUrl?: string;
    },
  ): Promise<HttpResponseRecord> {
    const url = `${options?.baseUrl ?? this.baseUrl}${path}`;
    const headers: Record<string, string> = {};
    if (options?.bearerToken) {
      headers['Authorization'] = `Bearer ${options.bearerToken}`;
    }
    let payload: string | undefined;
    if (options?.body !== undefined) {
      if (typeof options.body === 'string') {
        payload = options.body;
        headers['Content-Type'] = options.contentType ?? 'application/yaml';
      } else {
        payload = JSON.stringify(options.body);
        headers['Content-Type'] = options.contentType ?? 'application/json';
      }
    }

    const res = await fetch(url, { method, headers, body: payload });
    const bodyText = await res.text();
    const contentType = res.headers.get('content-type') ?? '';
    let json: unknown;
    try {
      json = bodyText ? (JSON.parse(bodyText) as unknown) : undefined;
    } catch {
      json = undefined;
    }

    const record: HttpResponseRecord = {
      method,
      path,
      status: res.status,
      contentType,
      bodyText,
      json,
    };
    this.lastResponse = record;
    this.capturedResponses.push(record);
    return record;
  }

  async requestAs(
    username: string,
    method: string,
    path: string,
    body?: unknown,
    contentType?: string,
  ): Promise<HttpResponseRecord> {
    const user = await this.ensureUser(username);
    return this.requestRaw(method, path, {
      bearerToken: user.token,
      body,
      contentType,
    });
  }

  actualName(name: string): string {
    return this.actualNames.get(name) ?? name;
  }

  isGitLabProvider(name: string): boolean {
    return this.gitLabProviderNames.has(name);
  }

  get onGitLab(): boolean {
    return this.isGitLabProvider(this.selectedProviderName);
  }

  resolveProviderName(label: string): string {
    if (label === 'docker-local' || label === 'Docker' || label === 'docker') {
      return 'platform-docker';
    }
    if (label === '<provider>') return this.selectedProviderName;
    return label;
  }

  getStubBaseUrl(): string {
    return getContainerStubBaseUrl();
  }

  trackSecret(secret: string): void {
    if (secret && !this.registeredSecrets.includes(secret)) {
      this.registeredSecrets.push(secret);
    }
  }

  async createCredential(
    username: string,
    spec: {
      readonly name: string;
      readonly domain:
        | 'asset_store'
        | 'external_service'
        | 'physical_twin'
        | 'compute_provider'
        | 'container_registry';
      readonly host?: string;
      readonly payload: Record<string, unknown>;
    },
  ): Promise<string> {
    const key = `${username}:${spec.name}`;
    const existing = this.credentialsByUserAndName.get(key);
    if (existing) return existing;

    const secretText =
      typeof spec.payload.token === 'string'
        ? spec.payload.token
        : typeof spec.payload.password === 'string'
          ? spec.payload.password
          : typeof spec.payload.key === 'string'
            ? spec.payload.key
            : '';
    this.trackSecret(secretText);

    const name = `${spec.name}${this.nameSuffix}`;
    const res = await this.requestAs(username, 'POST', '/me/credentials', {
      ...spec,
      name,
    });
    if (res.status !== 201) {
      throw new Error(
        `Failed creating credential ${key}: ${res.status} ${res.bodyText}`,
      );
    }
    const id = (res.json as { id: string }).id;
    this.actualNames.set(spec.name, name);
    this.credentialsByUserAndName.set(key, id);
    this.createdCredentialIds.push({ user: username, id });
    return id;
  }

  async createProvider(
    username: string,
    spec: {
      readonly name: string;
      readonly providerKind: 'docker' | 'gitlab';
      readonly isContinuousSupported?: boolean;
      readonly maxJobDurationSec?: number;
      readonly priority?: number;
      readonly capabilities?: Record<string, unknown>;
      readonly config: Record<string, unknown>;
      readonly credentialMetadataId?: string | null;
    },
  ): Promise<string> {
    const key = `${username}:${spec.name}`;
    const existing = this.providersByUserAndName.get(key);
    if (existing) return existing;

    const name = `${spec.name}${this.nameSuffix}`;
    const res = await this.requestAs(
      username,
      'POST',
      '/me/compute-providers',
      {
        ...spec,
        name,
      },
    );
    if (res.status !== 201) {
      throw new Error(
        `Failed creating provider ${key}: ${res.status} ${res.bodyText}`,
      );
    }
    const id = (res.json as { id: string }).id;
    this.actualNames.set(spec.name, name);
    if (spec.providerKind === 'gitlab') this.gitLabProviderNames.add(spec.name);
    this.providersByUserAndName.set(key, id);
    this.createdProviderIds.push({ user: username, id });
    return id;
  }

  async waitForExecution(
    username: string,
    executionId: string,
    predicate: (details: ExecutionDetailsDto) => boolean,
    timeoutMs = 30_000,
  ): Promise<ExecutionDetailsDto> {
    const deadline = Date.now() + timeoutMs;
    let latest: ExecutionDetailsDto | undefined;
    while (Date.now() < deadline) {
      const res = await this.requestAs(
        username,
        'GET',
        `/executions/${executionId}`,
      );
      if (res.status === 200) {
        latest = res.json as ExecutionDetailsDto;
        if (predicate(latest)) return latest;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(
      `Timed out waiting for execution ${executionId}; latest=${JSON.stringify(latest)}`,
    );
  }

  async waitForSummaryListed(
    username: string,
    executionId: string,
    timeoutMs = 10_000,
  ): Promise<ExecutionSummaryDto> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const res = await this.requestAs(username, 'GET', '/me/executions');
      if (res.status === 200) {
        const list = res.json as ExecutionSummaryDto[];
        const found = list.find((e) => e.id === executionId);
        if (found) return found;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Execution ${executionId} did not appear in list`);
  }

  disconnectDockerTls(): void {
    try {
      runDocker([
        'network',
        'disconnect',
        COMPOSE_NETWORK_CONTROL,
        DOCKER_TLS_CONTAINER,
      ]);
      this.disconnectedLinks.push({
        network: COMPOSE_NETWORK_CONTROL,
        container: DOCKER_TLS_CONTAINER,
        aliases: ['docker-remote-tls'],
      });
    } catch {
      // ignore if already disconnected
    }
  }

  blockDockerTlsDeletes(): void {
    setDockerTlsBlockDelete(true);
    this.dockerTlsDeleteBlocked = true;
  }

  unblockDockerTlsDeletes(): void {
    if (!this.dockerTlsDeleteBlocked) return;
    try {
      setDockerTlsBlockDelete(false);
    } catch {
      // ignore cleanup failures
    }
    this.dockerTlsDeleteBlocked = false;
  }

  blockGitLabPipelineSearch(): void {
    setGitLabPipelineSearchBlocked(true);
    this.gitLabSearchBlocked = true;
  }

  reconnectDockerLinks(): void {
    this.unblockDockerTlsDeletes();
    if (this.gitLabSearchBlocked) {
      try {
        setGitLabPipelineSearchBlocked(false);
      } catch {
        // ignore cleanup failures
      }
      this.gitLabSearchBlocked = false;
    }
    while (this.disconnectedLinks.length > 0) {
      const item = this.disconnectedLinks.pop()!;
      const aliasArgs = item.aliases.flatMap((a) => ['--alias', a]);
      try {
        runDocker([
          'network',
          'connect',
          ...aliasArgs,
          item.network,
          item.container,
        ]);
      } catch {
        // already connected
      }
    }
  }

  cleanupTempInfra(): void {
    for (const c of this.tempContainers) {
      try {
        runDocker(['rm', '-f', c]);
      } catch {
        // ignore
      }
    }
    this.tempContainers.length = 0;

    for (const db of this.tempDatabases) {
      dropTempDatabase(db);
    }
    this.tempDatabases.length = 0;
  }
}

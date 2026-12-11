import assert from 'node:assert/strict';
import { Given, Then, When } from '@cucumber/cucumber';
import type { ExecutionDetailsDto } from '../../../src/executions/index.js';
import {
  buildFixtureForProvider,
  ensureProviderReady,
  setupStandardUserCredentials,
  submitExecutionConfig,
} from '../support/execution-helpers.js';
import {
  assertGitLabPipelineCanceled,
  interruptGitLab,
  runningGitLabJobIdentity,
} from '../support/gitlab-relay.js';
import {
  COMPOSE_NETWORK_CONTROL,
  COMPOSE_NETWORK_EDGE,
  connectContainerToNetwork,
  createTempDatabase,
  disconnectContainerFromNetwork,
  EM_CONTAINER,
  GITLAB_OUTPUT_TIMEOUT_MS,
  GITLAB_SETTLE_TIMEOUT_MS,
  inspectExecutionContainer,
  isSwapLimitEnabled,
  listExecutionContainerIds,
  listExecutionNetworkIds,
  MQTT_NOTIFICATION_TIMEOUT_MS,
  RABBITMQ_CONTAINER,
  restartComposeService,
  runDocker,
  TEST_STUBS_CONTAINER,
  waitForHealthReady,
} from '../support/poc-infra.js';
import type { AcceptanceWorld } from '../support/world.js';

function disconnectProvider(world: AcceptanceWorld): void {
  if (world.onGitLab) interruptGitLab(world);
  else world.disconnectDockerTls();
}

function runningExecutionIdentity(
  world: AcceptanceWorld,
  id: string,
): string | Promise<string> {
  if (world.onGitLab) return runningGitLabJobIdentity(id);
  const container = inspectExecutionContainer(id);
  assert.ok(container.Running);
  return container.StartedAt;
}

Given(
  '{string} has registered credentials, a compute provider, one {string} execution, one {string} execution of {string}, and one {string} execution whose provider {string} is temporarily unreachable',
  { timeout: 130_000 },
  async function (
    this: AcceptanceWorld,
    username: string,
    completedStatus: string,
    runningStatus: string,
    dtName: string,
    terminatingStatus: string,
    providerLabel: string,
  ) {
    await setupStandardUserCredentials(this, username);
    const provider = await ensureProviderReady(this, username, providerLabel);
    this.selectedProviderName = provider;
    const isGitLab = provider === 'gitlab-ci';
    const runningProvider = isGitLab ? provider : 'platform-docker';
    const runningTimeoutMs = isGitLab ? 40_000 : 30_000;

    if (!isGitLab) {
      await this.createProvider(username, {
        name: 'alice-nf14-prov',
        providerKind: 'docker',
        config: {
          url: 'http://docker-socket-proxy:2375',
          defaultUser: '1000:1000',
        },
      });
    }

    // 2. Completed execution
    const completedId = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, 'at-oneoff-offline', 'platform-docker', {
        withConnections: false,
      }),
    );
    await this.waitForExecution(
      username,
      completedId,
      (d) => d.status === completedStatus && d.releaseState === 'released',
    );
    this.executionsByKey.set('nf14CompletedId', completedId);

    const runningId = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, dtName, runningProvider, {
        withConnections: false,
      }),
    );
    await this.waitForExecution(
      username,
      runningId,
      (d) => d.status === runningStatus,
      runningTimeoutMs,
    );
    this.executionsByKey.set('nf14RunningId', runningId);
    this.savedExecutionStart = await runningExecutionIdentity(this, runningId);

    const termId = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, dtName, provider, {
        withConnections: false,
      }),
    );
    await this.waitForExecution(
      username,
      termId,
      (d) => d.status === 'running',
      runningTimeoutMs,
    );
    disconnectProvider(this);
    const termRes = await this.requestAs(
      username,
      'POST',
      `/executions/${termId}/terminate`,
    );
    assert.equal(termRes.status, 202);
    const terminating = termRes.json as ExecutionDetailsDto;
    assert.equal(terminating.status, terminatingStatus);
    assert.equal(terminating.releaseState, 'pending');
    this.executionsByKey.set('nf14TerminatingId', termId);
  },
);

When(
  'the ExecMS restarts and provider connectivity is restored',
  async function (this: AcceptanceWorld) {
    restartComposeService('execution-manager');
    await waitForHealthReady(this.baseUrl, 30_000);
    const termId = this.executionsByKey.get('nf14TerminatingId')!;
    const termRes = await this.requestAs(
      'alice',
      'GET',
      `/executions/${termId}`,
    );
    assert.equal(termRes.status, 200);
    const terminating = termRes.json as ExecutionDetailsDto;
    assert.equal(terminating.status, 'terminating');
    assert.equal(terminating.releaseState, 'pending');
    const runningId = this.executionsByKey.get('nf14RunningId')!;
    const running = await this.waitForExecution(
      'alice',
      runningId,
      (d) => d.status === 'running',
    );
    this.outputBeforeProviderRecovery = running.nextOutputAfterId ?? 0;
    this.reconnectDockerLinks();
  },
);

Then(
  'persisted credential references, compute providers and ended execution records remain intact',
  async function (this: AcceptanceWorld) {
    const isGitLab = this.onGitLab;
    const credentialName = isGitLab ? 'gitlab-ci-token' : 'alice-git-cred';
    const providerName = isGitLab ? 'gitlab-ci' : 'alice-nf14-prov';
    const creds = await this.requestAs('alice', 'GET', '/me/credentials');
    assert.equal(creds.status, 200);
    assert.ok(
      (creds.json as Array<{ name: string }>).some(
        (c) => c.name === this.actualName(credentialName),
      ),
    );
    const provs = await this.requestAs('alice', 'GET', '/me/compute-providers');
    assert.equal(provs.status, 200);
    assert.ok(
      (provs.json as Array<{ name: string }>).some(
        (p) => p.name === this.actualName(providerName),
      ),
    );
    const completedId = this.executionsByKey.get('nf14CompletedId')!;
    const completed = await this.requestAs(
      'alice',
      'GET',
      `/executions/${completedId}`,
    );
    assert.equal(completed.status, 200);
    assert.equal((completed.json as ExecutionDetailsDto).status, 'completed');
  },
);

Then(
  '{string} continues running with its original process start time \\(not restarted) and new output continues to be collected',
  { timeout: GITLAB_OUTPUT_TIMEOUT_MS + 10_000 },
  async function (this: AcceptanceWorld, _dtName: string) {
    const runningId = this.executionsByKey.get('nf14RunningId')!;
    assert.equal(
      await runningExecutionIdentity(this, runningId),
      this.savedExecutionStart,
    );
    const cursor = this.outputBeforeProviderRecovery ?? 0;
    await this.waitForExecution(
      'alice',
      runningId,
      (d) =>
        d.status === 'running' &&
        d.reachability.isReachable &&
        (d.nextOutputAfterId ?? 0) > cursor,
      this.onGitLab ? GITLAB_OUTPUT_TIMEOUT_MS : 20_000,
    );
  },
);

Then(
  'the pending termination completes to status {string} with zero exclusive resources left',
  { timeout: GITLAB_SETTLE_TIMEOUT_MS + 10_000 },
  async function (this: AcceptanceWorld, expectedStatus: string) {
    const termId = this.executionsByKey.get('nf14TerminatingId')!;
    const done = await this.waitForExecution(
      'alice',
      termId,
      (d) => d.status === expectedStatus && d.releaseState === 'released',
      this.onGitLab ? GITLAB_SETTLE_TIMEOUT_MS : 25_000,
    );
    assert.equal(done.status, expectedStatus);
    if (this.onGitLab) {
      await assertGitLabPipelineCanceled(termId);
    } else {
      assert.equal(listExecutionContainerIds(termId).length, 0);
      assert.equal(listExecutionNetworkIds(termId).length, 0);
    }
  },
);

When(
  'connectivity between the ExecMS and {string} is interrupted across multiple observation intervals',
  async function (this: AcceptanceWorld, _providerLabel: string) {
    assert.ok(this.lastExecutionId);
    disconnectProvider(this);
    const unreachable = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => !d.reachability.isReachable,
      25_000,
    );
    const later = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) =>
        !d.reachability.isReachable &&
        d.reachability.lastAttemptAt !== unreachable.reachability.lastAttemptAt,
      15_000,
    );
    this.outputBeforeProviderRecovery = later.nextOutputAfterId ?? 0;
  },
);

Then(
  'the execution remains in status {string} and is not falsely marked ended',
  async function (this: AcceptanceWorld, expectedStatus: string) {
    assert.ok(this.lastExecutionId);
    const res = await this.requestAs(
      'alice',
      'GET',
      `/executions/${this.lastExecutionId}`,
    );
    assert.equal(res.status, 200);
    const details = res.json as ExecutionDetailsDto;
    assert.equal(details.status, expectedStatus);
    assert.equal(details.reachability.isReachable, false);
  },
);

When(
  'connectivity to {string} is restored',
  function (this: AcceptanceWorld, _providerLabel: string) {
    this.reconnectDockerLinks();
  },
);

Then(
  'status observation and output collection resume and subsequent termination succeeds cleanly',
  { timeout: GITLAB_OUTPUT_TIMEOUT_MS + GITLAB_SETTLE_TIMEOUT_MS + 10_000 },
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    const isGitLab = this.onGitLab;
    const cursor = this.outputBeforeProviderRecovery ?? 0;
    const recovered = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) =>
        d.status === 'running' &&
        d.reachability.isReachable &&
        (d.nextOutputAfterId ?? 0) > cursor,
      isGitLab ? GITLAB_OUTPUT_TIMEOUT_MS : 20_000,
    );
    assert.equal(recovered.reachability.isReachable, true);

    const term = await this.requestAs(
      'alice',
      'POST',
      `/executions/${this.lastExecutionId}/terminate`,
    );
    assert.equal(term.status, 202);
    const done = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.status === 'terminated' && d.releaseState === 'released',
      isGitLab ? GITLAB_SETTLE_TIMEOUT_MS : 20_000,
    );
    assert.equal(done.status, 'terminated');
    if (isGitLab) {
      await assertGitLabPipelineCanceled(this.lastExecutionId);
    }
  },
);

When(
  '{string} runs {string} with a low memory limit on the same {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    dtName: string,
    providerLabel: string,
  ) {
    this.executionsByKey.set('aliceContinuousId', this.lastExecutionId ?? '');
    const provider = this.resolveProviderName(providerLabel);
    const cfg = buildFixtureForProvider(this, dtName, provider, {
      withConnections: false,
      memoryMb: 16,
      pidsLimit: 32,
    });
    const oomId = await submitExecutionConfig(this, username, cfg);
    this.executionsByKey.set('oomId', oomId);
  },
);

Then(
  '{string} exceeds its limit and transitions to status {string}',
  async function (
    this: AcceptanceWorld,
    _dtName: string,
    expectedStatus: string,
  ) {
    const oomId = this.executionsByKey.get('oomId')!;
    const done = await this.waitForExecution(
      'alice',
      oomId,
      (d) => d.status === expectedStatus && d.releaseState === 'released',
      25_000,
    );
    assert.equal(done.status, expectedStatus);
    const output = done.output.map((o) => o.content).join('');
    assert.ok(output.includes('CGROUP_MEM_MAX=16777216'), output);
    assert.ok(output.includes('CGROUP_PIDS_MAX=32'), output);
    if (isSwapLimitEnabled()) {
      assert.ok(
        done.outcome?.reason === 'out_of_memory' ||
          done.outcome?.reason === 'exited_nonzero',
      );
    }
  },
);

Then(
  '{string} and the ExecMS continue running without disruption',
  async function (this: AcceptanceWorld, _dtName: string) {
    const contId = this.executionsByKey.get('aliceContinuousId')!;
    const contRes = await this.requestAs(
      'alice',
      'GET',
      `/executions/${contId}`,
    );
    assert.equal(contRes.status, 200);
    assert.equal((contRes.json as ExecutionDetailsDto).status, 'running');
    const ready = await this.requestRaw('GET', '/health/ready');
    assert.equal(ready.status, 200);
  },
);

function edgeHttpStatus(url: string, bearerToken?: string): number {
  const script =
    'const headers = process.env.NF17_TOKEN ? { Authorization: `Bearer ${process.env.NF17_TOKEN}` } : {}; ' +
    'fetch(process.env.NF17_URL, { headers, signal: AbortSignal.timeout(5000) })' +
    '.then((r) => console.log(r.status))' +
    '.catch((e) => { console.error(e); process.exit(1); });';
  const args = ['exec', '-e', `NF17_URL=${url}`];
  if (bearerToken) {
    args.push('-e', `NF17_TOKEN=${bearerToken}`);
  }
  args.push(TEST_STUBS_CONTAINER, 'node', '-e', script);
  return Number(runDocker(args));
}

async function waitForEdgeHealthReady(
  containerName: string,
  timeoutMs = 45_000,
): Promise<void> {
  const url = `http://${containerName}:4004/health/ready`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (edgeHttpStatus(url) === 200) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

Given(
  'the ExecMS is reconfigured via environment\\/configuration settings to a second standards-compliant OIDC authorisation server without code changes',
  { timeout: 60_000 },
  async function (this: AcceptanceWorld) {
    const dbExec = 'nf17_exec';
    const dbCred = 'nf17_cred';
    const dbProv = 'nf17_prov';
    for (const db of [dbExec, dbCred, dbProv]) {
      createTempDatabase(db);
      this.tempDatabases.push(db);
    }
    const image = runDocker([
      'inspect',
      '-f',
      '{{.Config.Image}}',
      EM_CONTAINER,
    ]);
    const containerName = `dtaas-nf17-${Date.now()}`;
    this.tempContainers.push(containerName);
    this.executionsByKey.set('nf17ContainerName', containerName);

    runDocker([
      'create',
      '--name',
      containerName,
      '--network',
      COMPOSE_NETWORK_EDGE,
      '-e',
      'EXECUTION_MANAGER_HOSTNAME=0.0.0.0',
      '-e',
      'EXECUTION_MANAGER_PORT=4004',
      '-e',
      'EXECUTION_MANAGER_ROUTE_PREFIX=execution-manager',
      '-e',
      `EXECUTION_MANAGER_DB_EXECUTIONS_URL=postgresql://execms:execms_poc_pass@execms-postgres:5432/${dbExec}`,
      '-e',
      `EXECUTION_MANAGER_DB_CREDENTIALS_URL=postgresql://execms:execms_poc_pass@execms-postgres:5432/${dbCred}`,
      '-e',
      `EXECUTION_MANAGER_DB_PROVIDERS_URL=postgresql://execms:execms_poc_pass@execms-postgres:5432/${dbProv}`,
      '-e',
      'EXECUTION_MANAGER_DB_POOL_MAX=3',
      '-e',
      'EXECUTION_MANAGER_AUTH_MODE=oidc',
      '-e',
      'EXECUTION_MANAGER_AUTH_ISSUER_URL=http://keycloak:8080/realms/dtaas-alt',
      '-e',
      'EXECUTION_MANAGER_AUTH_JWKS_URI=http://keycloak:8080/realms/dtaas-alt/protocol/openid-connect/certs',
      '-e',
      'EXECUTION_MANAGER_AUTH_AUDIENCE=execution-manager',
      '-e',
      'EXECUTION_MANAGER_CREDENTIALS_STORE_KIND=memory',
      '-e',
      'EXECUTION_MANAGER_MQTT_ENABLED=false',
      image,
      'node',
      'dist/src/main.js',
    ]);
    connectContainerToNetwork(COMPOSE_NETWORK_CONTROL, containerName);
    runDocker(['start', containerName]);
    await waitForEdgeHealthReady(containerName, 45_000);
  },
);

When(
  'a caller sends an authenticated REST request with a valid JWT from the second issuer and another with a JWT from the previous issuer',
  async function (this: AcceptanceWorld) {
    const containerName = this.executionsByKey.get('nf17ContainerName')!;
    const secondAuth = await this.ensureAltUser('alice');
    const firstAuth = await this.ensureUser('alice');
    const endpoint = `http://${containerName}:4004/execution-manager/me/executions`;
    const secondStatus = edgeHttpStatus(endpoint, secondAuth.token);
    const firstStatus = edgeHttpStatus(endpoint, firstAuth.token);
    this.executionsByKey.set('nf17SecondStatus', String(secondStatus));
    this.executionsByKey.set('nf17FirstStatus', String(firstStatus));
  },
);

Then(
  'the request from the second issuer is accepted and the request from the previous issuer is rejected',
  function (this: AcceptanceWorld) {
    assert.equal(this.executionsByKey.get('nf17SecondStatus'), '200');
    assert.equal(this.executionsByKey.get('nf17FirstStatus'), '401');
  },
);

Given(
  "the ExecMS is built as a container image and started via Docker Compose behind the platform's service router",
  async function (this: AcceptanceWorld) {
    await waitForHealthReady(this.baseUrl, 15_000);
  },
);

When(
  'a caller sends a health-check request and an authenticated execution request through the service router',
  async function (this: AcceptanceWorld) {
    const health = await this.requestRaw('GET', '/health/ready');
    assert.equal(health.status, 200);
    await this.ensureUser('alice');
    const id = await submitExecutionConfig(
      this,
      'alice',
      buildFixtureForProvider(this, 'at-oneoff-offline', 'platform-docker', {
        withConnections: false,
      }),
    );
    await this.waitForExecution(
      'alice',
      id,
      (d) => d.status === 'completed' && d.releaseState === 'released',
    );
  },
);

Then(
  'both requests are routed to the ExecMS and return expected responses',
  function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
  },
);

Given(
  "a client is subscribed to the platform's MQTT broker",
  async function (this: AcceptanceWorld) {
    this.mqttEvents.length = 0;
    await this.ensureMqttSubscribed();
  },
);

When(
  '{string} starts and terminates an execution via HTTP\\/REST',
  async function (this: AcceptanceWorld, username: string) {
    await this.ensureUser(username);
    const id = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, 'at-continuous', 'platform-docker', {
        withConnections: false,
      }),
    );
    await this.waitForExecution(username, id, (d) => d.status === 'running');

    // Also test broker disconnect resilience cleanly inside try/finally
    disconnectContainerFromNetwork(COMPOSE_NETWORK_EDGE, RABBITMQ_CONTAINER);
    try {
      const midCheck = await this.requestAs(
        username,
        'GET',
        `/executions/${id}`,
      );
      assert.equal(midCheck.status, 200);
    } finally {
      connectContainerToNetwork(COMPOSE_NETWORK_EDGE, RABBITMQ_CONTAINER, [
        'rabbitmq',
      ]);
    }
    await new Promise((r) => setTimeout(r, 4500));
    await this.ensureMqttSubscribed(true);

    const term = await this.requestAs(
      username,
      'POST',
      `/executions/${id}/terminate`,
    );
    assert.equal(term.status, 202);
    await this.waitForExecution(
      username,
      id,
      (d) => d.status === 'terminated' && d.releaseState === 'released',
    );
  },
);

Then(
  'management operations succeed over HTTP\\/REST and corresponding status notifications arrive via the MQTT broker',
  { timeout: MQTT_NOTIFICATION_TIMEOUT_MS + 5_000 },
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    const execId = this.lastExecutionId;
    const deadline = Date.now() + MQTT_NOTIFICATION_TIMEOUT_MS;
    const statuses = new Set<string>();
    while (Date.now() < deadline) {
      for (const msg of this.mqttEvents) {
        if (msg.event.executionId === execId) {
          statuses.add(msg.event.status);
        }
      }
      if (statuses.has('terminated')) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(
      statuses.has('terminated'),
      `Missing terminated MQTT event: ${JSON.stringify([...statuses])}`,
    );
  },
);

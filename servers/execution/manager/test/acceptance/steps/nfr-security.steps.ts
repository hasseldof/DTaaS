import assert from 'node:assert/strict';
import { Given, Then, When } from '@cucumber/cucumber';
import type { ExecutionDetailsDto } from '../../../src/executions/index.js';
import {
  assertNoExecutionResourcesLeft,
  buildFixtureForProvider,
  submitExecutionConfig,
} from '../support/execution-helpers.js';
import {
  COMPOSE_NETWORK_CONTROL,
  DOCKER_TLS_CONTAINER,
  EM_CONTAINER,
  fetchExpiredKeycloakToken,
  getPublishedPorts,
  inspectControlPlaneIp,
  inspectExecutionContainer,
  makeTamperedJwt,
  OPENBAO_CONTAINER,
  POSTGRES_CONTAINER,
  queryPostgresText,
  readContainerLogs,
  readPocDockerTlsCredential,
  setStubAuthPolicy,
  SOCKET_PROXY_CONTAINER,
} from '../support/poc-infra.js';
import type { AcceptanceWorld } from '../support/world.js';

When(
  'a caller sends an execution query over REST with no bearer token',
  async function (this: AcceptanceWorld) {
    await this.requestRaw('GET', '/me/executions');
  },
);

When(
  'a caller sends an execution query over REST with an expired bearer JWT',
  async function (this: AcceptanceWorld) {
    const expiredJwt = await fetchExpiredKeycloakToken('alice', 'alice-pass');
    await this.requestRaw('GET', '/me/executions', {
      bearerToken: expiredJwt,
    });
  },
);

When(
  'a caller sends an execution query over REST with a tampered bearer JWT',
  async function (this: AcceptanceWorld) {
    const alice = await this.ensureUser('alice');
    await this.requestRaw('GET', '/me/executions', {
      bearerToken: makeTamperedJwt(alice.token),
    });
  },
);

When(
  'a caller sends an execution query over REST with a JWT from an untrusted issuer',
  async function (this: AcceptanceWorld) {
    const altAlice = await this.ensureAltUser('alice');
    await this.requestRaw('GET', '/me/executions', {
      bearerToken: altAlice.token,
    });
  },
);

When(
  'a caller sends an execution query over REST with a valid bearer JWT for {string}',
  async function (this: AcceptanceWorld, username: string) {
    await this.requestAs(username, 'GET', '/me/executions');
  },
);

Then(
  'the request is rejected as unauthenticated',
  function (this: AcceptanceWorld) {
    assert.ok(this.lastResponse);
    assert.equal(this.lastResponse.status, 401);
  },
);

Then('the request is accepted', function (this: AcceptanceWorld) {
  assert.ok(this.lastResponse);
  assert.equal(this.lastResponse.status, 200);
});

When(
  'an unauthenticated caller requests the ExecMS health-check endpoint',
  async function (this: AcceptanceWorld) {
    await this.requestRaw('GET', '/health/ready');
  },
);

Then(
  'the request is accepted and reports service health',
  function (this: AcceptanceWorld) {
    assert.ok(this.lastResponse);
    assert.equal(this.lastResponse.status, 200);
    assert.equal(
      (this.lastResponse.json as { status?: string }).status,
      'ready',
    );
  },
);

Given(
  '{string} owns an active execution on {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    providerLabel: string,
  ) {
    const provider = this.resolveProviderName(providerLabel);
    const id = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, 'at-continuous', provider, {
        withConnections: false,
      }),
    );
    await this.waitForExecution(username, id, (d) => d.status === 'running');
  },
);

When(
  "{string} attempts to {word} {string}'s execution",
  async function (
    this: AcceptanceWorld,
    actor: string,
    operation: string,
    _owner: string,
  ) {
    assert.ok(this.lastExecutionId);
    if (operation === 'query') {
      await this.requestAs(actor, 'GET', `/executions/${this.lastExecutionId}`);
    } else if (operation === 'save') {
      await this.requestAs(
        actor,
        'POST',
        `/executions/${this.lastExecutionId}/save`,
      );
    } else {
      await this.requestAs(
        actor,
        'POST',
        `/executions/${this.lastExecutionId}/terminate`,
      );
    }
  },
);

Then('the request is rejected', function (this: AcceptanceWorld) {
  assert.ok(this.lastResponse);
  assert.ok(
    this.lastResponse.status === 403 || this.lastResponse.status === 404,
    `Expected 403/404, got ${this.lastResponse.status}`,
  );
});

Then(
  "{string}'s execution continues unaffected",
  async function (this: AcceptanceWorld, owner: string) {
    assert.ok(this.lastExecutionId);
    const res = await this.requestAs(
      owner,
      'GET',
      `/executions/${this.lastExecutionId}`,
    );
    assert.equal(res.status, 200);
    assert.equal((res.json as ExecutionDetailsDto).status, 'running');
  },
);

Given(
  '{string} has registered a private credential {string}',
  async function (this: AcceptanceWorld, username: string, credName: string) {
    await this.createCredential(username, {
      name: credName,
      domain: 'asset_store',
      host: 'test-stubs:8443',
      payload: { kind: 'token', token: 'alice-private-secret-nf5' },
    });
  },
);

When(
  '{string} attempts to view or update {string}',
  async function (this: AcceptanceWorld, actor: string, resourceName: string) {
    const credId = this.credentialsByUserAndName.get(`alice:${resourceName}`);
    if (credId) {
      await this.requestAs(actor, 'GET', `/credentials/${credId}`);
      return;
    }
    const provId = this.providersByUserAndName.get(`alice:${resourceName}`);
    assert.ok(provId);
    await this.requestAs(actor, 'PATCH', `/compute-providers/${provId}`, {
      displayName: 'hijacked',
    });
  },
);

When(
  '{string} attempts to reference in an execution request {string}',
  async function (this: AcceptanceWorld, actor: string, credName: string) {
    const cfg = buildFixtureForProvider(
      this,
      'at-git-private',
      'platform-docker',
      {
        withConnections: false,
        gitCredName: credName,
      },
    );
    await this.requestAs(actor, 'POST', '/me/executions', cfg);
  },
);

When(
  '{string} attempts to reference in a compute-provider request {string}',
  async function (this: AcceptanceWorld, actor: string, credName: string) {
    const credId = this.credentialsByUserAndName.get(`alice:${credName}`);
    assert.ok(credId);
    await this.requestAs(actor, 'POST', '/me/compute-providers', {
      name: 'bob-hijack-prov',
      providerKind: 'docker',
      config: {
        url: 'http://docker-socket-proxy:2375',
        defaultUser: '1000:1000',
      },
      credentialMetadataId: credId,
    });
  },
);

Then(
  'the request is rejected and {string} is neither exposed nor used',
  function (this: AcceptanceWorld, _credName: string) {
    assert.ok(this.lastResponse);
    assert.ok(
      this.lastResponse.status === 400 ||
        this.lastResponse.status === 403 ||
        this.lastResponse.status === 404,
      `Expected 400/403/404, got ${this.lastResponse.status}`,
    );
    assert.equal(
      this.lastResponse.bodyText.includes('alice-private-secret-nf5'),
      false,
    );
  },
);

Given(
  '{string} has registered a private compute provider {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    providerName: string,
  ) {
    await this.createProvider(username, {
      name: providerName,
      providerKind: 'docker',
      isContinuousSupported: true,
      maxJobDurationSec: 0,
      config: {
        url: 'http://docker-socket-proxy:2375',
        defaultUser: '1000:1000',
      },
    });
  },
);

When(
  '{string} attempts to target in an execution request {string}',
  async function (this: AcceptanceWorld, actor: string, providerName: string) {
    const cfg = buildFixtureForProvider(
      this,
      'at-oneoff-offline',
      providerName,
      {
        withConnections: false,
      },
    );
    await this.requestAs(actor, 'POST', '/me/executions', cfg);
  },
);

Then(
  'the request is rejected and {string} is unaffected',
  async function (this: AcceptanceWorld, providerName: string) {
    assert.ok(this.lastResponse);
    assert.ok(
      this.lastResponse.status === 400 ||
        this.lastResponse.status === 403 ||
        this.lastResponse.status === 404,
    );
    const id = this.providersByUserAndName.get(`alice:${providerName}`);
    const check = await this.requestAs(
      'alice',
      'GET',
      `/compute-providers/${id}`,
    );
    assert.equal(check.status, 200);
  },
);

Given(
  '{string} has registered recognisable test credentials and run an execution using them',
  async function (this: AcceptanceWorld, username: string) {
    await this.ensureUser(username);
    const stubHostPort = new URL(this.getStubBaseUrl()).host;
    const secret = 'NF7_RECOGNISABLE_SECRET_TOKEN_987654';
    await this.createCredential(username, {
      name: 'nf7-secret',
      domain: 'external_service',
      host: stubHostPort,
      payload: { kind: 'token', token: secret },
    });
    await setStubAuthPolicy('ce', secret);
    const cfg = buildFixtureForProvider(this, 'at-oneoff', 'platform-docker', {
      ceCredName: 'nf7-secret',
      dataCredName: undefined,
      cptCredName: undefined,
    });
    const execId = await submitExecutionConfig(this, username, cfg);
    await this.waitForExecution(
      username,
      execId,
      (d) => d.status === 'completed' && d.releaseState === 'released',
    );
  },
);

When(
  "the ExecMS's persistent data store is inspected directly",
  function (this: AcceptanceWorld) {
    const dumps = [
      queryPostgresText(
        'execms_credentials',
        'SELECT row_to_json(t) FROM (SELECT credential_metadata_id, name, owner_id, domain, secret_ref FROM credential_metadata) t',
      ),
      queryPostgresText(
        'execms_executions',
        'SELECT row_to_json(t) FROM (SELECT execution_id, dt_id, dt_config, compute_provider_snapshot FROM execution) t',
      ),
      queryPostgresText(
        'execms_providers',
        'SELECT row_to_json(t) FROM (SELECT compute_provider_id, name, config FROM compute_provider) t',
      ),
    ];
    this.executionsByKey.set('pgInspectionDump', dumps.join('\n'));
  },
);

Then(
  'records contain credential references only',
  function (this: AcceptanceWorld) {
    const dump = this.executionsByKey.get('pgInspectionDump') ?? '';
    assert.ok(dump.includes('em/managed/'));
  },
);

Then(
  'none of the recognisable credential secret values appear in any ExecMS record outside collected DT output',
  function (this: AcceptanceWorld) {
    const dump = this.executionsByKey.get('pgInspectionDump') ?? '';
    for (const secret of this.registeredSecrets) {
      assert.equal(dump.includes(secret), false, `Secret leaked into PG dump!`);
    }
  },
);

Given(
  '{string} has registered recognisable test credentials',
  async function (this: AcceptanceWorld, username: string) {
    await this.ensureUser(username);
    this.mqttEvents.length = 0;
    await this.ensureMqttSubscribed();
    await this.createCredential(username, {
      name: 'nf8-git-secret',
      domain: 'asset_store',
      host: 'test-stubs:8443',
      payload: { kind: 'token', token: 'NF8_BAD_GIT_SECRET_XYZ123' },
    });
  },
);

When(
  '{string} performs credential CRUD, provider CRUD, execution start\\/query\\/list, and triggers a failed asset-store or provider authentication error',
  async function (this: AcceptanceWorld, username: string) {
    await this.requestAs(username, 'GET', '/me/credentials');
    await this.requestAs(username, 'GET', '/compute-providers');
    const cfg = buildFixtureForProvider(
      this,
      'at-git-private',
      'platform-docker',
      {
        withConnections: false,
        gitCredName: 'nf8-git-secret',
      },
    );
    const execId = await submitExecutionConfig(this, username, cfg);
    await this.waitForExecution(
      username,
      execId,
      (d) => d.status === 'failed' && d.releaseState === 'released',
    );
    await this.requestAs(username, 'GET', `/executions/${execId}`);
    await this.requestAs(username, 'GET', '/me/executions');
  },
);

Then(
  'none of the recognisable credential secret values appear in any ExecMS-generated REST response, error detail or MQTT status notification',
  function (this: AcceptanceWorld) {
    const logs = readContainerLogs(EM_CONTAINER);
    const httpText = this.capturedResponses.map((r) => r.bodyText).join('\n');
    const mqttText = JSON.stringify(this.mqttEvents);
    for (const secret of this.registeredSecrets) {
      assert.equal(httpText.includes(secret), false, 'Secret leaked in REST!');
      assert.equal(mqttText.includes(secret), false, 'Secret leaked in MQTT!');
      assert.equal(logs.includes(secret), false, 'Secret leaked in EM logs!');
    }
  },
);

Given(
  '{string} has registered declared credentials \\({string}, {string}, {string}) and undeclared credentials \\({string}, {string})',
  async function (
    this: AcceptanceWorld,
    username: string,
    c1: string,
    c2: string,
    c3: string,
    u1: string,
    u2: string,
  ) {
    await this.ensureUser(username);
    const stubHostPort = new URL(this.getStubBaseUrl()).host;
    await this.createCredential(username, {
      name: c1,
      domain: 'asset_store',
      host: 'test-stubs:8443',
      payload: { kind: 'token', token: 'ALLOWED_STORE_SECRET_111' },
    });
    await this.createCredential(username, {
      name: c2,
      domain: 'external_service',
      host: stubHostPort,
      payload: { kind: 'token', token: 'ALLOWED_SVC_SECRET_222' },
    });
    await this.createCredential(username, {
      name: c3,
      domain: 'physical_twin',
      host: stubHostPort,
      payload: { kind: 'token', token: 'ALLOWED_PT_SECRET_333' },
    });
    await this.createCredential(username, {
      name: u1,
      domain: 'asset_store',
      host: 'test-stubs:8443',
      payload: { kind: 'token', token: 'UNDECLARED_STORE_SECRET_888' },
    });
    await this.createCredential(username, {
      name: u2,
      domain: 'external_service',
      host: stubHostPort,
      payload: { kind: 'token', token: 'UNDECLARED_SVC_SECRET_999' },
    });
  },
);

Given(
  'the ExecMS holds a recognisable compute-provider credential for {string}',
  function (this: AcceptanceWorld, _providerLabel: string) {
    const tlsCred = readPocDockerTlsCredential();
    assert.equal(tlsCred.kind, 'tls_client_cert');
    const keyMarker = tlsCred.key
      .split(/\r?\n/)
      .find((line) => !line.startsWith('---') && line.trim().length > 12);
    assert.ok(keyMarker);
    this.executionsByKey.set('providerKeyMarker', keyMarker);
  },
);

When(
  '{string} runs {string} declaring only the allowed credentials on {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    dtName: string,
    providerLabel: string,
  ) {
    const effectiveProvider =
      dtName === 'probe-creds' && providerLabel === 'docker-local'
        ? 'platform-docker-tls'
        : this.resolveProviderName(providerLabel);
    const cfg = buildFixtureForProvider(this, dtName, effectiveProvider, {
      gitCredName: 'store-allowed',
      ceCredName: 'svc-allowed',
      cptCredName: 'pt-allowed',
    });
    const execId = await submitExecutionConfig(this, username, cfg);
    await this.waitForExecution(
      username,
      execId,
      (d) => d.status === 'completed' && d.releaseState === 'released',
    );
  },
);

Then(
  'only the declared credentials are present inside the execution environment',
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    const res = await this.requestAs(
      'alice',
      'GET',
      `/executions/${this.lastExecutionId}`,
    );
    const output = (res.json as ExecutionDetailsDto).output
      .map((o) => o.content)
      .join('');
    assert.ok(
      output.includes('PROBE_CREDS_OK'),
      `Missing PROBE_CREDS_OK: ${output}`,
    );
    assert.ok(output.includes('ALLOWED_SVC_SECRET_222'));
    assert.ok(output.includes('ALLOWED_PT_SECRET_333'));
    assert.equal(output.includes('ALLOWED_STORE_SECRET_111'), false);
  },
);

Then(
  'neither the undeclared user credentials nor the compute-provider credential are present',
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    const res = await this.requestAs(
      'alice',
      'GET',
      `/executions/${this.lastExecutionId}`,
    );
    const output = (res.json as ExecutionDetailsDto).output
      .map((o) => o.content)
      .join('');
    assert.equal(output.includes('UNDECLARED_STORE_SECRET_888'), false);
    assert.equal(output.includes('UNDECLARED_SVC_SECRET_999'), false);
    const marker = this.executionsByKey.get('providerKeyMarker') ?? '';
    assert.ok(marker.length > 0);
    assert.equal(output.includes(marker), false);
  },
);

Given(
  '{string} has a {string} execution of {string} holding a sentinel file and open local port on {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    expectedStatus: string,
    dtName: string,
    providerLabel: string,
  ) {
    await this.ensureUser(username);
    const provider = this.resolveProviderName(providerLabel);
    const id = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, dtName, provider, {
        withConnections: false,
      }),
    );
    await this.waitForExecution(
      username,
      id,
      (d) => d.status === expectedStatus,
    );
    this.executionsByKey.set('aliceContinuousId', id);
    const info = inspectExecutionContainer(id);
    this.executionsByKey.set('aliceContinuousIp', info.IpAddress);
  },
);

When(
  '{string} runs {string} on the same {string} compute provider',
  async function (
    this: AcceptanceWorld,
    username: string,
    dtName: string,
    providerLabel: string,
  ) {
    await this.ensureUser(username);
    const provider = this.resolveProviderName(providerLabel);
    const cfg = buildFixtureForProvider(this, dtName, provider, {
      withConnections: false,
      forbiddenTargetHost: this.executionsByKey.get('aliceContinuousIp'),
      forbiddenTargetPort: 19090,
    });
    const id = await submitExecutionConfig(this, username, cfg);
    await this.waitForExecution(
      username,
      id,
      (d) =>
        (d.status === 'completed' || d.status === 'failed') &&
        d.releaseState === 'released',
    );
  },
);

Then(
  '{string} finishes with {string}',
  async function (this: AcceptanceWorld, _dtName: string, marker: string) {
    assert.ok(this.lastExecutionId);
    const user = this.users.has('bob') ? 'bob' : 'alice';
    const res = await this.requestAs(
      user,
      'GET',
      `/executions/${this.lastExecutionId}`,
    );
    assert.equal(res.status, 200);
    const details = res.json as ExecutionDetailsDto;
    assert.equal(details.status, 'completed', JSON.stringify(details));
    const joined = details.output.map((o) => o.content).join('');
    assert.ok(joined.includes(marker), `Expected ${marker} in ${joined}`);
    await assertNoExecutionResourcesLeft(this.lastExecutionId);
  },
);

Then(
  'every attempt to read files, inspect or signal processes, or connect to local ports of {string} fails',
  async function (this: AcceptanceWorld, _dtName: string) {
    assert.ok(this.lastExecutionId);
    const user = this.users.has('bob') ? 'bob' : 'alice';
    const res = await this.requestAs(
      user,
      'GET',
      `/executions/${this.lastExecutionId}`,
    );
    const joined = (res.json as ExecutionDetailsDto).output
      .map((o) => o.content)
      .join('');
    assert.ok(joined.includes('PROBE_COMPLETE'));
  },
);

Then(
  '{string} continues running undisturbed',
  async function (this: AcceptanceWorld, _dtName: string) {
    const id = this.executionsByKey.get('aliceContinuousId');
    assert.ok(id);
    const res = await this.requestAs('alice', 'GET', `/executions/${id}`);
    assert.equal(res.status, 200);
    assert.equal((res.json as ExecutionDetailsDto).status, 'running');
  },
);

When(
  '{string} runs {string} on a co-located {string} compute provider',
  async function (
    this: AcceptanceWorld,
    username: string,
    dtName: string,
    providerLabel: string,
  ) {
    // Verify NF12 zero host ports on all 4 control-plane containers too
    for (const c of [
      POSTGRES_CONTAINER,
      OPENBAO_CONTAINER,
      SOCKET_PROXY_CONTAINER,
      DOCKER_TLS_CONTAINER,
    ]) {
      assert.equal(
        getPublishedPorts(c),
        '',
        `Control-plane container ${c} must publish zero host ports`,
      );
    }

    const forbiddenControlHosts = [
      { host: inspectControlPlaneIp(POSTGRES_CONTAINER), port: 5432 },
      { host: inspectControlPlaneIp(OPENBAO_CONTAINER), port: 8200 },
      { host: inspectControlPlaneIp(SOCKET_PROXY_CONTAINER), port: 2375 },
      { host: inspectControlPlaneIp(DOCKER_TLS_CONTAINER), port: 2376 },
    ].filter((entry) => entry.host.length > 0);

    const provider = this.resolveProviderName(providerLabel);
    const cfg = buildFixtureForProvider(this, dtName, provider, {
      forbiddenControlHosts,
    });
    const id = await submitExecutionConfig(this, username, cfg);
    await this.waitForExecution(
      username,
      id,
      (d) =>
        (d.status === 'completed' || d.status === 'failed') &&
        d.releaseState === 'released',
    );
  },
);

Then(
  'every attempt to reach the ExecMS database, credential store or compute-provider control interface fails',
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    const res = await this.requestAs(
      'alice',
      'GET',
      `/executions/${this.lastExecutionId}`,
    );
    const details = res.json as ExecutionDetailsDto;
    assert.equal(details.status, 'completed');
    const joined = details.output.map((o) => o.content).join('');
    assert.ok(joined.includes('PROBE_COMPLETE'));
  },
);

// Guard unused constant warning if needed
void COMPOSE_NETWORK_CONTROL;

import assert from 'node:assert/strict';
import { Given, Then, When } from '@cucumber/cucumber';
import type { ExecutionDetailsDto } from '../../../src/executions/index.js';
import type { DtConfigPayload } from '../fixtures/dt-fixtures.js';
import {
  assertNoProviderResourcesLeft,
  buildFixtureForProvider,
  ensureProviderReady,
  registerGitLabProvider,
  setupStandardUserCredentials,
  submitExecutionConfig,
} from '../support/execution-helpers.js';
import {
  clearStubEvents,
  getStubEvents,
  readPocDockerTlsCredential,
  setStubAuthPolicy,
} from '../support/poc-infra.js';
import type { AcceptanceWorld } from '../support/world.js';

Given(
  'DT user {string} is authenticated with the ExecMS',
  async function (this: AcceptanceWorld, username: string) {
    await this.ensureUser(username);
  },
);

Given(
  '{string} has registered valid credentials for her test asset store, external service and physical twin',
  async function (this: AcceptanceWorld, username: string) {
    await setupStandardUserCredentials(this, username);
  },
);

Given(
  'platform Docker compute providers are registered and reachable',
  async function (this: AcceptanceWorld) {
    const res = await this.requestAs(
      'alice',
      'GET',
      '/platform/compute-providers',
    );
    assert.equal(res.status, 200);
    const list = res.json as Array<{ name: string; status: string }>;
    assert.ok(
      list.some((p) => p.name === 'platform-docker' && p.status === 'ready'),
      `platform-docker must be registered and ready: ${res.bodyText}`,
    );
  },
);

Given(
  'a compatible compute provider {string} is registered and reachable',
  async function (this: AcceptanceWorld, providerLabel: string) {
    this.selectedProviderName = await ensureProviderReady(
      this,
      'alice',
      providerLabel,
    );
  },
);

Given(
  'a platform-configured compute provider {string} exists',
  async function (this: AcceptanceWorld, providerName: string) {
    const res = await this.requestAs(
      'alice',
      'GET',
      '/platform/compute-providers',
    );
    assert.equal(res.status, 200);
    const list = res.json as Array<{ name: string }>;
    assert.ok(list.some((p) => p.name === providerName));
  },
);

When(
  '{string} registers a credential {string} with a secret value',
  async function (this: AcceptanceWorld, username: string, credName: string) {
    await this.createCredential(username, {
      name: credName,
      domain: 'asset_store',
      host: 'test-stubs:8443',
      payload: { kind: 'token', token: 'wrong-initial-token-999' },
    });
  },
);

Then(
  "listing {string}'s credentials includes a reference to {string}",
  async function (this: AcceptanceWorld, username: string, credName: string) {
    const res = await this.requestAs(username, 'GET', '/me/credentials');
    assert.equal(res.status, 200);
    const list = res.json as Array<{ name: string; secret?: unknown }>;
    const match = list.find((c) => c.name === this.actualName(credName));
    assert.ok(match, `Expected credential ${credName} in list`);
    assert.equal(match.secret, undefined);
    assert.ok(!res.bodyText.includes('wrong-initial-token-999'));
  },
);

When(
  '{string} updates {string} with a new secret value',
  async function (this: AcceptanceWorld, username: string, credName: string) {
    const credId = this.credentialsByUserAndName.get(`${username}:${credName}`);
    assert.ok(credId);
    const updatedSecret = 'alice-git-token-v1';
    this.trackSecret(updatedSecret);
    const res = await this.requestAs(
      username,
      'PUT',
      `/credentials/${credId}/secret`,
      { payload: { kind: 'token', token: updatedSecret } },
    );
    assert.equal(res.status, 200);
  },
);

Then(
  'subsequent operations using {string} succeed with the updated credential',
  async function (this: AcceptanceWorld, credName: string) {
    await setStubAuthPolicy('git-private', 'alice-git-token-v1');
    await clearStubEvents();
    const cfg = buildFixtureForProvider(
      this,
      'at-git-private',
      'platform-docker',
      {
        withConnections: false,
        gitCredName: credName,
        gitTag: 'v1.0.0',
        gitSubpath: 'subpath-dt',
      },
    );
    const execId = await submitExecutionConfig(this, 'alice', cfg);
    const finished = await this.waitForExecution(
      'alice',
      execId,
      (d) =>
        (d.status === 'completed' || d.status === 'failed') &&
        d.releaseState === 'released',
      25_000,
    );
    assert.equal(
      finished.status,
      'completed',
      `Expected git-private execution to succeed with updated credential: ${JSON.stringify(finished)}`,
    );
    const events = await getStubEvents();
    assert.ok(events.some((e) => e.target === 'git:at-private'));
  },
);

When(
  '{string} removes {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    resourceName: string,
  ) {
    const credId = this.credentialsByUserAndName.get(
      `${username}:${resourceName}`,
    );
    if (credId) {
      let res = await this.requestAs(
        username,
        'DELETE',
        `/credentials/${credId}`,
      );
      for (let i = 0; i < 12 && res.status === 409; i += 1) {
        await new Promise((r) => setTimeout(r, 250));
        res = await this.requestAs(
          username,
          'DELETE',
          `/credentials/${credId}`,
        );
      }
      assert.equal(res.status, 200, res.bodyText);
      return;
    }
    const provId = this.providersByUserAndName.get(
      `${username}:${resourceName}`,
    );
    assert.ok(provId, `Unknown resource ${resourceName}`);
    const res = await this.requestAs(
      username,
      'DELETE',
      `/compute-providers/${provId}`,
    );
    assert.equal(res.status, 204);
  },
);

Then(
  "listing {string}'s credentials no longer includes {string}",
  async function (this: AcceptanceWorld, username: string, credName: string) {
    const res = await this.requestAs(username, 'GET', '/me/credentials');
    assert.equal(res.status, 200);
    const list = res.json as Array<{ name: string }>;
    assert.equal(
      list.some((c) => c.name === this.actualName(credName)),
      false,
    );
  },
);

When(
  '{string} registers a compute provider {string} referencing her valid credential',
  async function (
    this: AcceptanceWorld,
    username: string,
    providerName: string,
  ) {
    const credPayload = readPocDockerTlsCredential();
    const credId = await this.createCredential(username, {
      name: `${providerName}-cert`,
      domain: 'compute_provider',
      host: 'docker-remote-tls',
      payload: credPayload as unknown as Record<string, unknown>,
    });
    await this.createProvider(username, {
      name: providerName,
      providerKind: 'docker',
      isContinuousSupported: true,
      maxJobDurationSec: 0,
      priority: 20,
      config: { url: 'https://127.0.0.1:59997', defaultUser: '1000:1000' },
      credentialMetadataId: credId,
    });
  },
);

Then(
  'listing compute providers returns both {string} and {string}',
  async function (
    this: AcceptanceWorld,
    userProv: string,
    platformProv: string,
  ) {
    const res = await this.requestAs('alice', 'GET', '/compute-providers');
    assert.equal(res.status, 200);
    const names = (res.json as Array<{ name: string }>).map((p) => p.name);
    assert.ok(names.includes(this.actualName(userProv)));
    assert.ok(names.includes(platformProv));
  },
);

When(
  "{string} updates {string}'s endpoint configuration",
  async function (
    this: AcceptanceWorld,
    username: string,
    providerName: string,
  ) {
    const id = this.providersByUserAndName.get(`${username}:${providerName}`);
    assert.ok(id);
    const res = await this.requestAs(
      username,
      'PATCH',
      `/compute-providers/${id}`,
      {
        config: {
          url: 'https://docker-remote-tls:2376',
          defaultUser: '1000:1000',
        },
      },
    );
    assert.equal(res.status, 200);
  },
);

Then(
  'executions targeting {string} use the updated configuration',
  async function (this: AcceptanceWorld, providerName: string) {
    const cfg = buildFixtureForProvider(
      this,
      'at-oneoff-offline',
      providerName,
      {
        withConnections: false,
      },
    );
    const execId = await submitExecutionConfig(this, 'alice', cfg);
    const done = await this.waitForExecution(
      'alice',
      execId,
      (d) =>
        (d.status === 'completed' || d.status === 'failed') &&
        d.releaseState === 'released',
      25_000,
    );
    assert.equal(done.status, 'completed');
    assert.equal(
      done.computeProviderId,
      this.providersByUserAndName.get(`alice:${providerName}`),
    );
  },
);

Then(
  'listing compute providers no longer includes {string}',
  async function (this: AcceptanceWorld, providerName: string) {
    const res = await this.requestAs('alice', 'GET', '/compute-providers');
    assert.equal(res.status, 200);
    const names = (res.json as Array<{ name: string }>).map((p) => p.name);
    assert.equal(names.includes(this.actualName(providerName)), false);
  },
);

When(
  '{string} submits a credential registration with missing required fields',
  async function (this: AcceptanceWorld, username: string) {
    await this.requestAs(username, 'POST', '/me/credentials', {
      name: 'bad-cred',
    });
  },
);

When(
  '{string} submits an update or removal targeting an unknown credential',
  async function (this: AcceptanceWorld, username: string) {
    const unknownId = '01930000-0000-7000-8000-000000000999';
    const updateRes = await this.requestAs(
      username,
      'PUT',
      `/credentials/${unknownId}/secret`,
      { payload: { kind: 'token', token: 'does-not-matter' } },
    );
    assert.equal(updateRes.status, 404, updateRes.bodyText);
    await this.requestAs(username, 'DELETE', `/credentials/${unknownId}`);
  },
);

When(
  '{string} submits a compute-provider registration referencing an unknown credential',
  async function (this: AcceptanceWorld, username: string) {
    await this.requestAs(username, 'POST', '/me/compute-providers', {
      name: 'bad-prov-ref',
      providerKind: 'docker',
      config: {
        url: 'http://docker-socket-proxy:2375',
        defaultUser: '1000:1000',
      },
      credentialMetadataId: '01930000-0000-7000-8000-000000000999',
    });
  },
);

When(
  '{string} submits a compute-provider registration with invalid connection parameters',
  async function (this: AcceptanceWorld, username: string) {
    await this.requestAs(username, 'POST', '/me/compute-providers', {
      name: 'bad-prov-params',
      providerKind: 'docker',
      config: { url: 'not-a-valid-url', defaultUser: '0:0' },
    });
  },
);

When(
  '{string} submits an update or removal targeting an unknown compute provider',
  async function (this: AcceptanceWorld, username: string) {
    const unknownId = '01930000-0000-7000-8000-000000000999';
    const patchRes = await this.requestAs(
      username,
      'PATCH',
      `/compute-providers/${unknownId}`,
      { displayName: 'nope' },
    );
    assert.equal(patchRes.status, 404, patchRes.bodyText);
    await this.requestAs(username, 'DELETE', `/compute-providers/${unknownId}`);
  },
);

When(
  '{string} submits an update or removal targeting a platform-configured compute provider',
  async function (this: AcceptanceWorld, username: string) {
    const listRes = await this.requestAs(
      username,
      'GET',
      '/platform/compute-providers',
    );
    const platform = (listRes.json as Array<{ id: string }>)[0];
    assert.ok(platform);
    const patchRes = await this.requestAs(
      username,
      'PATCH',
      `/compute-providers/${platform.id}`,
      { displayName: 'nope' },
    );
    assert.equal(patchRes.status, 403, patchRes.bodyText);
    await this.requestAs(
      username,
      'DELETE',
      `/compute-providers/${platform.id}`,
    );
  },
);

Given(
  '{string} has an active execution running on her registered compute provider {string}',
  { timeout: 75_000 },
  async function (
    this: AcceptanceWorld,
    username: string,
    providerName: string,
  ) {
    if (providerName.includes('gitlab')) {
      await registerGitLabProvider(this, username, providerName);
      this.selectedProviderName = providerName;
      await startRunning(this, username, 'at-oneoff-long', providerName);
      return;
    }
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
    const cfg = buildFixtureForProvider(this, 'at-continuous', providerName, {
      withConnections: false,
    });
    const execId = await submitExecutionConfig(this, username, cfg);
    await this.waitForExecution(
      username,
      execId,
      (d) => d.status === 'running',
    );
  },
);

Given(
  '{string} has an ended execution whose exclusive resources have not yet been released on her registered compute provider {string}',
  { timeout: 75_000 },
  async function (
    this: AcceptanceWorld,
    username: string,
    providerName: string,
  ) {
    if (providerName.includes('gitlab')) {
      await registerGitLabProvider(this, username, providerName, {
        viaRelay: true,
      });
      this.selectedProviderName = providerName;
      await endWithReleasePending(
        this,
        username,
        buildFixtureForProvider(this, 'at-oneoff-offline', providerName, {
          withConnections: false,
        }),
      );
      return;
    }
    const credPayload = readPocDockerTlsCredential();
    const credId = await this.createCredential(username, {
      name: `${providerName}-tls`,
      domain: 'compute_provider',
      host: 'docker-remote-tls',
      payload: credPayload as unknown as Record<string, unknown>,
    });
    await this.createProvider(username, {
      name: providerName,
      providerKind: 'docker',
      isContinuousSupported: true,
      maxJobDurationSec: 0,
      config: {
        url: 'https://docker-remote-tls:2376',
        defaultUser: '1000:1000',
      },
      credentialMetadataId: credId,
    });
    this.blockDockerTlsDeletes();
    const cfg = buildFixtureForProvider(
      this,
      'at-oneoff-offline',
      providerName,
      {
        withConnections: false,
      },
    );
    const execId = await submitExecutionConfig(this, username, cfg);
    const exec = await this.waitForExecution(
      username,
      execId,
      (d) => d.status === 'completed' && d.releaseState === 'pending',
    );
    assert.equal(exec.status, 'completed');
    assert.equal(exec.releaseState, 'pending');
  },
);

When(
  '{string} attempts to remove {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    resourceName: string,
  ) {
    const credId =
      this.credentialsByUserAndName.get(`${username}:${resourceName}`) ??
      this.credentialsByUserAndName.get(`alice:${resourceName}`);
    if (credId) {
      await this.requestAs(username, 'DELETE', `/credentials/${credId}`);
      return;
    }
    const provId =
      this.providersByUserAndName.get(`${username}:${resourceName}`) ??
      this.providersByUserAndName.get(`alice:${resourceName}`);
    assert.ok(provId);
    await this.requestAs(username, 'DELETE', `/compute-providers/${provId}`);
  },
);

Then(
  'the request is rejected with a reason stating executions still depend on it',
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastResponse);
    assert.equal(this.lastResponse.status, 409);
    const detail =
      (this.lastResponse.json as { detail?: string })?.detail ?? '';
    assert.match(detail.toLowerCase(), /execution|depend|in use/);
  },
);

Then(
  '{string} remains registered',
  async function (this: AcceptanceWorld, resourceName: string) {
    this.reconnectDockerLinks();
    const actual = this.actualName(resourceName);
    if (this.credentialsByUserAndName.has(`alice:${resourceName}`)) {
      const res = await this.requestAs('alice', 'GET', '/me/credentials');
      assert.equal(res.status, 200);
      const names = (res.json as Array<{ name: string }>).map((c) => c.name);
      assert.ok(names.includes(actual));
      return;
    }
    const res = await this.requestAs('alice', 'GET', '/me/compute-providers');
    assert.equal(res.status, 200);
    const names = (res.json as Array<{ name: string }>).map((p) => p.name);
    assert.ok(names.includes(actual));
  },
);

Given(
  '{string} is referenced by registered compute provider {string}',
  async function (
    this: AcceptanceWorld,
    credName: string,
    providerName: string,
  ) {
    await this.ensureUser('alice');
    if (this.onGitLab) {
      await registerGitLabProvider(this, 'alice', providerName, {
        credentialName: credName,
      });
      return;
    }
    const credPayload = readPocDockerTlsCredential();
    const credId = await this.createCredential('alice', {
      name: credName,
      domain: 'compute_provider',
      host: 'docker-remote-tls',
      payload: credPayload as unknown as Record<string, unknown>,
    });
    await this.createProvider('alice', {
      name: providerName,
      providerKind: 'docker',
      config: {
        url: 'https://docker-remote-tls:2376',
        defaultUser: '1000:1000',
      },
      credentialMetadataId: credId,
    });
  },
);

Given(
  '{string} is referenced by an active execution',
  { timeout: 75_000 },
  async function (this: AcceptanceWorld, credName: string) {
    await this.ensureUser('alice');
    if (this.onGitLab) {
      await createServiceCredential(this, credName);
      const cfg = buildFixtureForProvider(
        this,
        'at-oneoff-long',
        this.selectedProviderName,
        { withConnections: false },
      );
      cfg.push({
        schema: 'dtaas/dt/external-service/v1alpha1',
        name: 'ce-bound',
        endpoint: `${this.getStubBaseUrl()}/ce/at`,
        credentialRef: { scope: 'user', name: this.actualName(credName) },
      });
      await startRunning(this, 'alice', cfg);
      return;
    }
    await this.createCredential('alice', {
      name: credName,
      domain: 'asset_store',
      host: 'test-stubs:8443',
      payload: { kind: 'token', token: 'alice-git-token-v1' },
    });
    const cfg = buildFixtureForProvider(
      this,
      'at-continuous',
      'platform-docker',
      {
        withConnections: false,
      },
    );
    // Also bind alice-cred as git credential for this continuous DT
    cfg.push({
      schema: 'dtaas/dt/asset/v1alpha1',
      name: 'git-bound',
      mode: 'stage',
      targetPath: '/model',
      source: {
        type: 'git',
        uri: 'https://test-stubs:8443/git/at-public.git',
        credentialRef: { scope: 'user', name: this.actualName(credName) },
      },
    });
    const execId = await submitExecutionConfig(this, 'alice', cfg);
    await this.waitForExecution('alice', execId, (d) => d.status === 'running');
  },
);

Given(
  '{string} is referenced by an ended execution whose exclusive resources are unreleased',
  { timeout: 75_000 },
  async function (this: AcceptanceWorld, credName: string) {
    await this.ensureUser('alice');
    if (this.onGitLab) {
      await createServiceCredential(this, credName);
      await endWithReleasePending(
        this,
        'alice',
        buildFixtureForProvider(this, 'at-oneoff', this.selectedProviderName, {
          ceCredName: credName,
          dataCredName: undefined,
          cptCredName: undefined,
        }),
      );
      return;
    }
    await this.createCredential('alice', {
      name: credName,
      domain: 'asset_store',
      host: 'test-stubs:8443',
      payload: { kind: 'token', token: 'alice-git-token-v1' },
    });
    this.blockDockerTlsDeletes();
    const cfg = buildFixtureForProvider(
      this,
      'at-oneoff-offline',
      'platform-docker-tls',
      { withConnections: false },
    );
    cfg.push({
      schema: 'dtaas/dt/asset/v1alpha1',
      name: 'git-bound',
      mode: 'stage',
      targetPath: '/model',
      source: {
        type: 'git',
        uri: 'https://test-stubs:8443/git/at-public.git',
        credentialRef: { scope: 'user', name: this.actualName(credName) },
      },
    });
    const execId = await submitExecutionConfig(this, 'alice', cfg);
    const details = await this.waitForExecution(
      'alice',
      execId,
      (d) => d.status === 'completed' && d.releaseState === 'pending',
    );
    assert.equal(details.status, 'completed');
    assert.equal(details.releaseState, 'pending');
  },
);

When(
  '{string} attempts to remove credential {string}',
  async function (this: AcceptanceWorld, username: string, credName: string) {
    const id = this.credentialsByUserAndName.get(`${username}:${credName}`);
    assert.ok(id);
    await this.requestAs(username, 'DELETE', `/credentials/${id}`);
  },
);

Then(
  'the request is rejected with a reason stating the credential is in use',
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastResponse);
    assert.equal(this.lastResponse.status, 409);
    const detail =
      (this.lastResponse.json as { detail?: string })?.detail ?? '';
    assert.match(detail.toLowerCase(), /credential|grant|referenced|in use/);
  },
);

Then(
  'no exclusive resources for that execution remain on {string}',
  async function (this: AcceptanceWorld, _providerLabel: string) {
    assert.ok(this.lastExecutionId);
    const details = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.releaseState === 'released' || d.releaseState === 'not_needed',
      25_000,
    );
    assert.ok(
      details.releaseState === 'released' ||
        details.releaseState === 'not_needed',
    );
    await assertNoProviderResourcesLeft(this, details);
  },
);

async function startRunning(
  world: AcceptanceWorld,
  username: string,
  dt: string | DtConfigPayload,
  providerName?: string,
): Promise<void> {
  const cfg =
    typeof dt === 'string'
      ? buildFixtureForProvider(world, dt, providerName, {
          withConnections: false,
        })
      : dt;
  const execId = await submitExecutionConfig(world, username, cfg);
  await world.waitForExecution(
    username,
    execId,
    (d) => d.status === 'running',
    60_000,
  );
}

// The relay refuses the pipeline search that GitLab release needs, so the
// execution ends and its release stays pending until the relay allows it.
async function endWithReleasePending(
  world: AcceptanceWorld,
  username: string,
  cfg: DtConfigPayload,
): Promise<void> {
  world.blockGitLabPipelineSearch();
  const execId = await submitExecutionConfig(world, username, cfg);
  const details: ExecutionDetailsDto = await world.waitForExecution(
    username,
    execId,
    (d) =>
      ['completed', 'failed', 'terminated'].includes(d.status) &&
      d.releaseState === 'pending',
    60_000,
  );
  assert.equal(details.releaseState, 'pending');
}

async function createServiceCredential(
  world: AcceptanceWorld,
  credName: string,
): Promise<void> {
  await world.createCredential('alice', {
    name: credName,
    domain: 'external_service',
    host: new URL(world.getStubBaseUrl()).host,
    payload: { kind: 'token', token: 'alice-ce-token-v1' },
  });
}

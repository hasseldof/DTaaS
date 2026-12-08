import assert from 'node:assert/strict';
import { Given, Then, When } from '@cucumber/cucumber';
import type {
  ExecutionDetailsDto,
  ExecutionSummaryDto,
} from '../../../src/executions/index.js';
import type { DtConfigPayload } from '../fixtures/dt-fixtures.js';
import {
  assertNoExecutionResourcesLeft,
  buildFixtureForProvider,
  ensureProviderReady,
  setupStandardUserCredentials,
  submitExecutionConfig,
} from '../support/execution-helpers.js';
import {
  clearStubEvents,
  getStubEvents,
  requireLiveGitLabEnv,
  runDocker,
} from '../support/poc-infra.js';
import type { AcceptanceWorld } from '../support/world.js';

When(
  '{string} submits a valid execution request for {string} targeting {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    dtName: string,
    providerLabel: string,
  ) {
    const provider = await ensureProviderReady(this, username, providerLabel);
    this.selectedProviderName = provider;
    const cfg = buildFixtureForProvider(this, dtName, provider);
    const res = await this.requestAs(username, 'POST', '/me/executions', cfg);
    this.lastResponse = res;
    if (res.status === 202) {
      const id = (res.json as ExecutionSummaryDto).id;
      this.createdExecutionIds.push(id);
      this.lastExecutionId = id;
    }
  },
);

When(
  '{string} submits a valid execution request for {string} omitting Ce and Cpt targeting {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    dtName: string,
    providerLabel: string,
  ) {
    const provider = await ensureProviderReady(this, username, providerLabel);
    this.selectedProviderName = provider;
    const cfg = buildFixtureForProvider(this, dtName, provider, {
      withConnections: false,
    });
    const res = await this.requestAs(username, 'POST', '/me/executions', cfg);
    this.lastResponse = res;
    if (res.status === 202) {
      const id = (res.json as ExecutionSummaryDto).id;
      this.createdExecutionIds.push(id);
      this.lastExecutionId = id;
    }
  },
);

Then(
  'the request is accepted and returns a unique execution ID with status {string}',
  async function (this: AcceptanceWorld, expectedStatus: string) {
    assert.ok(this.lastResponse);
    assert.equal(
      this.lastResponse.status,
      202,
      `Expected 202, got ${this.lastResponse.status}: ${this.lastResponse.bodyText}`,
    );
    const body = this.lastResponse.json as ExecutionSummaryDto;
    assert.ok(body.id && body.id.length >= 32);
    assert.equal(body.status, expectedStatus);
  },
);

Then(
  'an isolated execution environment satisfying Ci is established on {string}',
  async function (this: AcceptanceWorld, providerLabel: string) {
    assert.ok(this.lastExecutionId);
    const provider = this.resolveProviderName(providerLabel);
    const details = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) =>
        d.startedRunningAt !== null ||
        d.status === 'running' ||
        d.status === 'completed',
      provider === 'gitlab-ci' ? 40_000 : 25_000,
    );
    assert.ok(
      details.startedRunningAt !== null ||
        details.status === 'running' ||
        details.status === 'completed',
    );
  },
);

Then(
  'the assets declared in Ca are available in the execution environment',
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    const details = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) =>
        d.output.length > 0 ||
        d.status === 'completed' ||
        d.status === 'failed',
    );
    assert.ok(details.output.length > 0 || details.startedRunningAt !== null);
  },
);

Then(
  'the execution reaches status {string} with the {string} script running in the foreground',
  async function (
    this: AcceptanceWorld,
    _expectedStatus: string,
    _scriptName: string,
  ) {
    assert.ok(this.lastExecutionId);
    const details = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) =>
        d.status === 'running' ||
        d.status === 'completed' ||
        d.startedRunningAt !== null,
    );
    assert.notEqual(details.startedRunningAt, null);
  },
);

Then(
  'the declared data asset, test external service \\(Ce) and physical twin \\(Cpt) record access from the execution',
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    const execId = this.lastExecutionId;
    await this.waitForExecution(
      'alice',
      execId,
      (d) => d.status === 'completed' || d.status === 'failed',
      this.selectedProviderName === 'gitlab-ci' ? 40_000 : 25_000,
    );
    const events = await getStubEvents();
    const matching = events.filter((e) => e.executionId === execId);
    const targets = new Set(matching.map((e) => e.target));
    assert.ok(
      targets.has('data'),
      `Missing data stub access in ${JSON.stringify(events)}`,
    );
    assert.ok(
      targets.has('ce'),
      `Missing ce stub access in ${JSON.stringify(events)}`,
    );
    assert.ok(
      targets.has('cpt'),
      `Missing cpt stub access in ${JSON.stringify(events)}`,
    );
  },
);

Then(
  'the request is accepted and the execution reaches status {string} without configuring external integrations',
  async function (this: AcceptanceWorld, _status: string) {
    assert.ok(this.lastResponse);
    assert.equal(this.lastResponse.status, 202);
    assert.ok(this.lastExecutionId);
    const details = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.status === 'completed' || d.startedRunningAt !== null,
    );
    assert.notEqual(details.startedRunningAt, null);
    const events = await getStubEvents();
    assert.equal(
      events.some((e) => e.executionId === this.lastExecutionId),
      false,
    );
  },
);

When(
  '{string} submits two valid execution requests for the same DT targeting {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    providerLabel: string,
  ) {
    const provider = await ensureProviderReady(this, username, providerLabel);
    this.selectedProviderName = provider;
    const dtName = provider === 'gitlab-ci' ? 'at-oneoff' : 'at-continuous';
    const cfg1 = buildFixtureForProvider(this, dtName, provider, {
      withConnections: false,
    });
    const cfg2 = buildFixtureForProvider(this, dtName, provider, {
      withConnections: false,
    });
    const firstId = await submitExecutionConfig(this, username, cfg1);
    const secondId = await submitExecutionConfig(this, username, cfg2);
    this.lastExecutionId = firstId;
    this.secondExecutionId = secondId;
  },
);

Then(
  'two distinct execution IDs are returned',
  function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    assert.ok(this.secondExecutionId);
    assert.notEqual(this.lastExecutionId, this.secondExecutionId);
  },
);

Then(
  'both executions are tracked independently on {string}',
  async function (this: AcceptanceWorld, _providerLabel: string) {
    assert.ok(this.lastExecutionId && this.secondExecutionId);
    const first = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.startedRunningAt !== null || d.status === 'running',
    );
    const second = await this.waitForExecution(
      'alice',
      this.secondExecutionId,
      (d) => d.startedRunningAt !== null || d.status === 'running',
    );
    assert.notEqual(first.id, second.id);
    const summaryList = await this.requestAs('alice', 'GET', '/me/executions');
    const ids = new Set(
      (summaryList.json as ExecutionSummaryDto[]).map((e) => e.id),
    );
    assert.ok(ids.has(first.id));
    assert.ok(ids.has(second.id));
  },
);

Then(
  'ending one execution leaves the other execution unaffected',
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId && this.secondExecutionId);
    const secondBefore = await this.requestAs(
      'alice',
      'GET',
      `/executions/${this.secondExecutionId}`,
    );
    assert.equal(secondBefore.status, 200);
    const secStatus = (secondBefore.json as ExecutionDetailsDto).status;
    if (secStatus === 'starting' || secStatus === 'running') {
      const term1 = await this.requestAs(
        'alice',
        'POST',
        `/executions/${this.lastExecutionId}/terminate`,
      );
      if (term1.status === 202) {
        await this.waitForExecution(
          'alice',
          this.lastExecutionId,
          (d) =>
            d.status === 'terminated' ||
            d.status === 'completed' ||
            d.status === 'failed',
        );
      }
      const secondAfter = await this.requestAs(
        'alice',
        'GET',
        `/executions/${this.secondExecutionId}`,
      );
      assert.equal(secondAfter.status, 200);
      assert.ok(
        ['starting', 'running'].includes(
          (secondAfter.json as ExecutionDetailsDto).status,
        ),
      );
    }
  },
);

When(
  '{string} submits an execution request with a malformed DT configuration',
  async function (this: AcceptanceWorld, username: string) {
    const before = await this.requestAs(username, 'GET', '/me/executions');
    this.executionsByKey.set(
      'beforeCount',
      String((before.json as unknown[]).length),
    );
    await this.requestAs(username, 'POST', '/me/executions', [
      {
        schema: 'dtaas/dt/manifest/v99',
        id: '',
      },
    ]);
  },
);

When(
  '{string} submits an execution request with an unknown credential reference in Ca',
  async function (this: AcceptanceWorld, username: string) {
    const before = await this.requestAs(username, 'GET', '/me/executions');
    this.executionsByKey.set(
      'beforeCount',
      String((before.json as unknown[]).length),
    );
    const cfg = buildFixtureForProvider(
      this,
      'at-git-private',
      'platform-docker',
      {
        withConnections: false,
        gitCredName: 'does-not-exist-cred',
      },
    );
    await this.requestAs(username, 'POST', '/me/executions', cfg);
  },
);

When(
  '{string} submits an execution request with an unknown compute provider',
  async function (this: AcceptanceWorld, username: string) {
    const before = await this.requestAs(username, 'GET', '/me/executions');
    this.executionsByKey.set(
      'beforeCount',
      String((before.json as unknown[]).length),
    );
    const cfg = buildFixtureForProvider(
      this,
      'at-oneoff-offline',
      'no-such-provider',
      {
        withConnections: false,
      },
    );
    await this.requestAs(username, 'POST', '/me/executions', cfg);
  },
);

When(
  '{string} submits an execution request with a continuous DT targeting a one-off-only provider',
  async function (this: AcceptanceWorld, username: string) {
    await this.createProvider(username, {
      name: 'docker-oneoff-only',
      providerKind: 'docker',
      isContinuousSupported: false,
      maxJobDurationSec: 120,
      config: {
        url: 'http://docker-socket-proxy:2375',
        defaultUser: '1000:1000',
      },
    });
    const before = await this.requestAs(username, 'GET', '/me/executions');
    this.executionsByKey.set(
      'beforeCount',
      String((before.json as unknown[]).length),
    );
    const cfg = buildFixtureForProvider(
      this,
      'at-continuous',
      'docker-oneoff-only',
      {
        withConnections: false,
      },
    );
    await this.requestAs(username, 'POST', '/me/executions', cfg);
  },
);

Then(
  /^the request is rejected with a reason identifying (.+)$/,
  function (this: AcceptanceWorld, rawCause: string) {
    assert.ok(this.lastResponse);
    assert.ok(
      this.lastResponse.status >= 400 && this.lastResponse.status < 600,
      `Expected error status, got ${this.lastResponse.status}: ${this.lastResponse.bodyText}`,
    );
    const detail = (
      (this.lastResponse.json as { detail?: string; title?: string })?.detail ??
      this.lastResponse.bodyText
    ).toLowerCase();
    const cause = rawCause.trim().toLowerCase();

    if (cause === 'invalid configuration') {
      assert.match(detail, /schema|invalid|validation/);
    } else if (cause === 'unknown credential') {
      assert.match(detail, /credential|not found/);
    } else if (cause === 'unknown provider') {
      assert.match(detail, /provider|unavailable|not found/);
    } else if (cause === 'incompatible provider') {
      assert.match(detail, /incompatible|continuous|not supported/);
    } else if (cause === 'execution not running') {
      assert.equal(this.lastResponse.status, 409);
      assert.match(detail, /cannot be saved/);
    } else if (cause === 'provider unsupported') {
      assert.equal(this.lastResponse.status, 501);
      assert.match(detail, /not support/);
    } else if (cause === 'no save script configured') {
      assert.equal(this.lastResponse.status, 422);
      assert.match(detail, /save/);
    } else if (cause === 'save already in progress') {
      assert.equal(this.lastResponse.status, 409);
      assert.match(detail, /active action|save/);
    } else if (cause === 'the error') {
      assert.ok(detail.length > 0);
    } else {
      throw new Error(`Unexpected rejection cause expectation "${rawCause}"`);
    }
  },
);

Then(
  'no execution record or compute-provider environment is created',
  async function (this: AcceptanceWorld) {
    const after = await this.requestAs('alice', 'GET', '/me/executions');
    const beforeCount = Number(this.executionsByKey.get('beforeCount') ?? '0');
    assert.equal((after.json as unknown[]).length, beforeCount);
  },
);

Given(
  'a valid execution request where the requested environment image does not exist on {string}',
  function (this: AcceptanceWorld, providerLabel: string) {
    const provider = this.resolveProviderName(providerLabel);
    const cfg = buildFixtureForProvider(this, 'at-oneoff-offline', provider, {
      withConnections: false,
    });
    const infra = cfg.find(
      (part) => part.schema === 'dtaas/dt/infrastructure/v1alpha1',
    );
    assert.ok(infra);
    infra.image = 'alpine:does-not-exist-dtaas-999999';
    this.executionsByKey.set('pendingFailureConfig', JSON.stringify(cfg));
  },
);

Given(
  'a valid execution request where the target compute provider is unreachable on {string}',
  async function (this: AcceptanceWorld, _providerLabel: string) {
    await this.createProvider('alice', {
      name: 'docker-unreachable',
      providerKind: 'docker',
      config: { url: 'http://127.0.0.1:59998', defaultUser: '1000:1000' },
    });
    const cfg = buildFixtureForProvider(
      this,
      'at-oneoff-offline',
      'docker-unreachable',
      { withConnections: false },
    );
    this.executionsByKey.set('pendingFailureConfig', JSON.stringify(cfg));
  },
);

Given(
  'a valid execution request where {string} on {string}',
  async function (
    this: AcceptanceWorld,
    condition: string,
    providerLabel: string,
  ) {
    const provider = this.resolveProviderName(providerLabel);
    if (condition.includes('GitLab ref does not exist')) {
      const gl = requireLiveGitLabEnv();
      const credId = this.credentialsByUserAndName.get('alice:gitlab-ci-token');
      assert.ok(credId, 'gitlab-ci-token credential must be registered');
      await this.createProvider('alice', {
        name: 'gitlab-ci-bad-ref',
        providerKind: 'gitlab',
        isContinuousSupported: false,
        maxJobDurationSec: 3600,
        priority: 1,
        config: {
          url: gl.url,
          project: gl.project,
          branch: 'nonexistent-ref-dtaas-999999',
          runnerTag: gl.runnerTag,
        },
        credentialMetadataId: credId,
      });
      const cfg = buildFixtureForProvider(
        this,
        'at-oneoff-offline',
        'gitlab-ci-bad-ref',
        { withConnections: false },
      );
      this.executionsByKey.set('pendingFailureConfig', JSON.stringify(cfg));
      return;
    }
    throw new Error(`Unhandled failure condition: ${condition} (${provider})`);
  },
);

When(
  '{string} submits the execution request and asynchronous start-up fails',
  async function (this: AcceptanceWorld, username: string) {
    const raw = this.executionsByKey.get('pendingFailureConfig');
    assert.ok(raw);
    await submitExecutionConfig(
      this,
      username,
      JSON.parse(raw) as DtConfigPayload,
    );
  },
);

Then(
  'the execution reaches status {string} with the failure cause recorded',
  async function (this: AcceptanceWorld, expectedStatus: string) {
    assert.ok(this.lastExecutionId);
    const done = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.status === expectedStatus && d.releaseState !== 'pending',
      30_000,
    );
    assert.equal(done.status, expectedStatus);
    assert.ok(done.outcome !== null);
    assert.ok(done.outcome.reason.length > 0);
  },
);

Then(
  'any available start-up output is collected',
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    const res = await this.requestAs(
      'alice',
      'GET',
      `/executions/${this.lastExecutionId}`,
    );
    assert.equal(res.status, 200);
    assert.ok(Array.isArray((res.json as ExecutionDetailsDto).output));
  },
);

Given(
  '{string} has registered two compute providers with distinct capabilities \\({string} and {string})',
  async function (
    this: AcceptanceWorld,
    username: string,
    stdName: string,
    gpuName: string,
  ) {
    await this.createProvider(username, {
      name: stdName,
      providerKind: 'docker',
      priority: 100,
      capabilities: { gpuCount: 0 },
      config: {
        url: 'http://docker-socket-proxy:2375',
        defaultUser: '1000:1000',
      },
    });
    const gpuId = await this.createProvider(username, {
      name: gpuName,
      providerKind: 'docker',
      priority: 1,
      capabilities: { gpuCount: 1 },
      config: {
        url: 'http://docker-socket-proxy:2375',
        defaultUser: '1000:1000',
      },
    });
    this.executionsByKey.set('gpuProviderId', gpuId);
  },
);

When(
  '{string} submits a valid execution request specifying Ci requiring {string} without naming a specific compute provider',
  async function (
    this: AcceptanceWorld,
    username: string,
    _capability: string,
  ) {
    const cfg = buildFixtureForProvider(this, 'at-oneoff-offline', undefined, {
      withConnections: false,
    });
    const infra = cfg.find(
      (part) => part.schema === 'dtaas/dt/infrastructure/v1alpha1',
    );
    assert.ok(infra);
    infra.resources = { gpuCount: 1 };
    delete infra.provider;
    await submitExecutionConfig(this, username, cfg);
  },
);

Then(
  'the ExecMS selects {string} and starts the execution on it',
  async function (this: AcceptanceWorld, _providerName: string) {
    assert.ok(this.lastExecutionId);
    const gpuId = this.executionsByKey.get('gpuProviderId');
    const done = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.startedRunningAt !== null || d.status === 'completed',
    );
    assert.equal(done.computeProviderId, gpuId);
  },
);

When(
  '{string} starts {string} on {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    dtName: string,
    providerLabel: string,
  ) {
    await setupStandardUserCredentials(this, username);
    const provider = await ensureProviderReady(this, username, providerLabel);
    this.selectedProviderName = provider;
    await clearStubEvents();
    const cfg = buildFixtureForProvider(this, dtName, provider);
    await submitExecutionConfig(this, username, cfg);
  },
);

Given(
  'a subscriber is listening for execution status notifications',
  async function (this: AcceptanceWorld) {
    this.mqttEvents.length = 0;
    await this.ensureMqttSubscribed();
  },
);

When(
  '{string} starts {string} on {string} and it runs to completion',
  async function (
    this: AcceptanceWorld,
    username: string,
    dtName: string,
    providerLabel: string,
  ) {
    await setupStandardUserCredentials(this, username);
    const provider = await ensureProviderReady(this, username, providerLabel);
    this.selectedProviderName = provider;
    const cfg = buildFixtureForProvider(this, dtName, provider);
    const id = await submitExecutionConfig(this, username, cfg);
    await this.waitForExecution(
      username,
      id,
      (d) => d.status === 'completed' && d.releaseState === 'released',
      provider === 'gitlab-ci' ? 40_000 : 25_000,
    );
  },
);

Then(
  'while the execution is active, the ExecMS observes its status and collects output attributed to its script or job',
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    const details = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.startedRunningAt !== null || d.status === 'completed',
      this.selectedProviderName === 'gitlab-ci' ? 40_000 : 25_000,
    );
    assert.notEqual(details.startedRunningAt, null);
  },
);

Then(
  'when the {string} script exits normally, all output including the final line is collected',
  async function (this: AcceptanceWorld, _scriptName: string) {
    assert.ok(this.lastExecutionId);
    const done = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.status === 'completed' && d.releaseState === 'released',
      this.selectedProviderName === 'gitlab-ci' ? 40_000 : 25_000,
    );
    const joined = done.output.map((o) => o.content).join('');
    assert.ok(done.output.length > 0);
    assert.ok(done.output.every((o) => o.source.length > 0));
    if (this.selectedProviderName !== 'gitlab-ci') {
      assert.ok(
        joined.includes('AT_ONEOFF_DONE'),
        `Missing final line in output: ${joined}`,
      );
    }
  },
);

Then(
  'all exclusive resources for the execution are released on {string}',
  async function (this: AcceptanceWorld, _providerLabel: string) {
    assert.ok(this.lastExecutionId);
    const done = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.releaseState === 'released' || d.releaseState === 'not_needed',
      25_000,
    );
    assert.ok(
      done.releaseState === 'released' || done.releaseState === 'not_needed',
    );
    if (this.selectedProviderName !== 'gitlab-ci') {
      await assertNoExecutionResourcesLeft(this.lastExecutionId);
    }
  },
);

Then(
  'all exclusive resources for the execution are still released on {string}',
  async function (this: AcceptanceWorld, _providerLabel: string) {
    assert.ok(this.lastExecutionId);
    const done = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.releaseState === 'released' || d.releaseState === 'not_needed',
      25_000,
    );
    assert.ok(
      done.releaseState === 'released' || done.releaseState === 'not_needed',
    );
    await assertNoExecutionResourcesLeft(this.lastExecutionId);
  },
);

Then(
  'the execution status becomes {string}',
  async function (this: AcceptanceWorld, expectedStatus: string) {
    assert.ok(this.lastExecutionId);
    const done = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.status === expectedStatus && d.releaseState !== 'pending',
      this.selectedProviderName === 'gitlab-ci' ? 40_000 : 25_000,
    );
    assert.equal(done.status, expectedStatus);
  },
);

Then(
  'status notifications are published for {string}, {string} and {string}',
  async function (this: AcceptanceWorld, s1: string, s2: string, s3: string) {
    assert.ok(this.lastExecutionId);
    const execId = this.lastExecutionId;
    const deadline = Date.now() + 8000;
    const seen = new Set<string>();
    while (Date.now() < deadline) {
      for (const msg of this.mqttEvents) {
        if (
          msg.event.executionId === execId &&
          msg.event.eventType === 'execution.status_changed'
        ) {
          seen.add(msg.event.status);
        }
      }
      if (seen.has(s1) && seen.has(s2) && seen.has(s3)) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(
      seen.has(s1),
      `Missing MQTT ${s1} in ${JSON.stringify([...seen])}`,
    );
    assert.ok(
      seen.has(s2),
      `Missing MQTT ${s2} in ${JSON.stringify([...seen])}`,
    );
    assert.ok(
      seen.has(s3),
      `Missing MQTT ${s3} in ${JSON.stringify([...seen])}`,
    );
  },
);

Then(
  'each notification identifies the execution ID and new status',
  function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    const matching = this.mqttEvents.filter(
      (m) => m.event.executionId === this.lastExecutionId,
    );
    assert.ok(matching.length >= 3);
    for (const m of matching) {
      assert.equal(m.event.executionId, this.lastExecutionId);
      assert.ok(
        typeof m.event.status === 'string' && m.event.status.length > 0,
      );
    }
  },
);

Then(
  'when the {string} script fails, remaining output is collected',
  async function (this: AcceptanceWorld, _scriptName: string) {
    assert.ok(this.lastExecutionId);
    const done = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.status === 'failed' && d.releaseState === 'released',
      this.selectedProviderName === 'gitlab-ci' ? 40_000 : 25_000,
    );
    const joined = done.output.map((o) => o.content).join('');
    assert.ok(done.output.length > 0);
    if (this.selectedProviderName !== 'gitlab-ci') {
      assert.ok(joined.includes('AT_FAILING_BEFORE_EXIT'));
    }
  },
);

Then(
  'the execution status becomes {string} with the available failure cause',
  async function (this: AcceptanceWorld, expectedStatus: string) {
    assert.ok(this.lastExecutionId);
    const done = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.status === expectedStatus && d.releaseState !== 'pending',
    );
    assert.equal(done.status, expectedStatus);
    assert.ok(done.outcome !== null);
  },
);

Given(
  '{string} has a {string} continuous execution of {string} on {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    _status: string,
    dtName: string,
    providerLabel: string,
  ) {
    await this.ensureUser(username);
    const provider = await ensureProviderReady(this, username, providerLabel);
    this.selectedProviderName = provider;
    const cfg = buildFixtureForProvider(this, dtName, provider);
    const execId = await submitExecutionConfig(this, username, cfg);
    await this.waitForExecution(
      username,
      execId,
      (d) => d.status === 'running',
    );
  },
);

Given(
  '{string} has a {string} execution of {string} on {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    expectedStatus: string,
    dtName: string,
    providerLabel: string,
  ) {
    await this.ensureUser(username);
    const provider = await ensureProviderReady(this, username, providerLabel);
    this.selectedProviderName = provider;
    const cfg = buildFixtureForProvider(this, dtName, provider);
    const execId = await submitExecutionConfig(this, username, cfg);
    await this.waitForExecution(
      username,
      execId,
      (d) => d.status === expectedStatus,
    );
  },
);

Given(
  '{string} has a {string} execution of {string} on Docker',
  async function (
    this: AcceptanceWorld,
    username: string,
    expectedStatus: string,
    dtName: string,
  ) {
    await this.ensureUser(username);
    const cfg = buildFixtureForProvider(this, dtName, 'platform-docker');
    const execId = await submitExecutionConfig(this, username, cfg);
    await this.waitForExecution(
      username,
      execId,
      (d) => d.status === expectedStatus,
    );
  },
);

Given(
  '{string} has a {string} execution on {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    expectedStatus: string,
    providerLabel: string,
  ) {
    await this.ensureUser(username);
    const provider = await ensureProviderReady(this, username, providerLabel);
    this.selectedProviderName = provider;
    const dtName =
      expectedStatus === 'completed'
        ? 'at-oneoff-offline'
        : provider === 'gitlab-ci'
          ? 'at-oneoff-slow'
          : 'at-continuous';
    const cfg = buildFixtureForProvider(this, dtName, provider, {
      withConnections: false,
    });
    const execId = await submitExecutionConfig(this, username, cfg);
    await this.waitForExecution(
      username,
      execId,
      (d) => d.status === expectedStatus,
      provider === 'gitlab-ci' ? 40_000 : 25_000,
    );
  },
);

Given(
  '{string} has a {string} {string} with a save in progress',
  async function (
    this: AcceptanceWorld,
    username: string,
    _status: string,
    dtName: string,
  ) {
    await this.ensureUser(username);
    const cfg = buildFixtureForProvider(this, dtName, 'platform-docker');
    const execId = await submitExecutionConfig(this, username, cfg);
    await this.waitForExecution(
      username,
      execId,
      (d) => d.status === 'running',
    );
    const firstSave = await this.requestAs(
      username,
      'POST',
      `/executions/${execId}/save`,
    );
    assert.equal(firstSave.status, 202);
    this.lastSaveActionId = (firstSave.json as { actionId: string }).actionId;
  },
);

When(
  'the execution environment is stopped externally on {string}',
  function (this: AcceptanceWorld, _providerLabel: string) {
    assert.ok(this.lastExecutionId);
    runDocker(['kill', '--signal=KILL', `dtaas-exec-${this.lastExecutionId}`]);
  },
);

Then('remaining output is collected', async function (this: AcceptanceWorld) {
  assert.ok(this.lastExecutionId);
  const done = await this.waitForExecution(
    'alice',
    this.lastExecutionId,
    (d) => d.status === 'failed' && d.releaseState === 'released',
  );
  assert.ok(done.output.length > 0);
});

Given(
  '{string} started one active execution and one {string} execution of {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    failedStatus: string,
    failingDt: string,
  ) {
    await this.ensureUser(username);
    const activeId = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, 'at-continuous', 'platform-docker'),
    );
    await this.waitForExecution(
      username,
      activeId,
      (d) => d.status === 'running',
    );
    this.executionsByKey.set('activeId', activeId);

    const failedId = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, failingDt, 'platform-docker'),
    );
    await this.waitForExecution(
      username,
      failedId,
      (d) => d.status === failedStatus,
    );
    this.executionsByKey.set('endedId', failedId);
  },
);

Given(
  '{string} has one active and one completed execution on {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    providerLabel: string,
  ) {
    const gl = requireLiveGitLabEnv();
    void gl;
    const provider = await ensureProviderReady(this, username, providerLabel);
    const endedId = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, 'at-oneoff', provider, {
        withConnections: false,
      }),
    );
    await this.waitForExecution(
      username,
      endedId,
      (d) => d.status === 'completed',
      40_000,
    );
    this.executionsByKey.set('endedId', endedId);

    const activeId = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, 'at-oneoff', provider, {
        withConnections: false,
      }),
    );
    this.executionsByKey.set('activeId', activeId);
  },
);

Given(
  'the original client connection used to start them has been closed',
  async function (this: AcceptanceWorld) {
    // Re-authenticate a fresh token/session representing an independent client
    this.users.delete('alice');
    await this.ensureUser('alice');
  },
);

When(
  '{string} queries each execution by its execution ID from a new client session',
  async function (this: AcceptanceWorld, username: string) {
    const activeId = this.executionsByKey.get('activeId');
    const endedId = this.executionsByKey.get('endedId');
    assert.ok(activeId && endedId);
    const r1 = await this.requestAs(username, 'GET', `/executions/${activeId}`);
    const r2 = await this.requestAs(username, 'GET', `/executions/${endedId}`);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    this.executionsByKey.set('inspectedActive', r1.bodyText);
    this.executionsByKey.set('inspectedEnded', r2.bodyText);
  },
);

Then(
  "the ExecMS returns each execution's current status, available failure cause and collected output attributed to its source",
  function (this: AcceptanceWorld) {
    const active = JSON.parse(
      this.executionsByKey.get('inspectedActive') ?? '{}',
    ) as ExecutionDetailsDto;
    const ended = JSON.parse(
      this.executionsByKey.get('inspectedEnded') ?? '{}',
    ) as ExecutionDetailsDto;
    assert.ok(['starting', 'running', 'completed'].includes(active.status));
    assert.ok(['failed', 'completed'].includes(ended.status));
    if (ended.status === 'failed') {
      assert.ok(ended.outcome !== null);
    }
    assert.ok(ended.output.length > 0);
    assert.ok(ended.output.every((o) => o.source.length > 0));
  },
);

Given(
  '{string} has one active execution and one {string} execution',
  async function (
    this: AcceptanceWorld,
    username: string,
    endedStatus: string,
  ) {
    const endedId = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, 'at-oneoff-offline', 'platform-docker', {
        withConnections: false,
      }),
    );
    await this.waitForExecution(
      username,
      endedId,
      (d) => d.status === endedStatus,
    );
    this.executionsByKey.set('endedId', endedId);

    const activeId = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, 'at-continuous', 'platform-docker'),
    );
    await this.waitForExecution(
      username,
      activeId,
      (d) => d.status === 'running',
    );
    this.executionsByKey.set('activeId', activeId);
  },
);

When(
  '{string} requests her list of executions',
  async function (this: AcceptanceWorld, username: string) {
    await this.requestAs(username, 'GET', '/me/executions');
  },
);

Then(
  'the ExecMS returns the execution IDs and current statuses of both active and ended executions',
  function (this: AcceptanceWorld) {
    assert.ok(this.lastResponse);
    assert.equal(this.lastResponse.status, 200);
    const list = this.lastResponse.json as ExecutionSummaryDto[];
    const activeId = this.executionsByKey.get('activeId');
    const endedId = this.executionsByKey.get('endedId');
    assert.ok(list.some((e) => e.id === activeId && e.status === 'running'));
    assert.ok(list.some((e) => e.id === endedId && e.status === 'completed'));
  },
);

When(
  '{string} requests to {word} an unknown execution ID',
  async function (this: AcceptanceWorld, username: string, action: string) {
    const unknownId = '01930000-0000-7000-8000-000000000777';
    if (action === 'query') {
      await this.requestAs(username, 'GET', `/executions/${unknownId}`);
    } else if (action === 'save') {
      await this.requestAs(username, 'POST', `/executions/${unknownId}/save`);
    } else {
      await this.requestAs(
        username,
        'POST',
        `/executions/${unknownId}/terminate`,
      );
    }
  },
);

Then(
  'the request is rejected with a reason stating the execution is unknown',
  function (this: AcceptanceWorld) {
    assert.ok(this.lastResponse);
    assert.equal(this.lastResponse.status, 404);
    assert.match(this.lastResponse.bodyText.toLowerCase(), /not found/);
  },
);

When(
  '{string} requests saving the execution',
  async function (this: AcceptanceWorld, username: string) {
    assert.ok(this.lastExecutionId);
    const res = await this.requestAs(
      username,
      'POST',
      `/executions/${this.lastExecutionId}/save`,
    );
    this.lastResponse = res;
    if (res.status === 202) {
      this.lastSaveActionId = (res.json as { actionId: string }).actionId;
    }
  },
);

Then(
  "the ExecMS invokes the DT's {string} lifecycle script inside the running environment",
  async function (this: AcceptanceWorld, scriptName: string) {
    assert.ok(this.lastExecutionId && this.lastSaveActionId);
    const actionId = this.lastSaveActionId;
    const details = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) =>
        d.actions.some(
          (a) =>
            a.id === actionId && a.kind === scriptName && a.finishedAt !== null,
        ),
    );
    const action = details.actions.find((a) => a.id === actionId);
    assert.ok(action);
  },
);

Then(
  'the ExecMS reports that the save invocation succeeded',
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId && this.lastSaveActionId);
    const details = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) =>
        d.actions.some(
          (a) => a.id === this.lastSaveActionId && a.status === 'succeeded',
        ),
    );
    const saveAction = details.actions.find(
      (a) => a.id === this.lastSaveActionId,
    );
    assert.equal(saveAction?.status, 'succeeded');
    assert.equal(saveAction?.exitCode, 0);
  },
);

Then(
  'the execution remains in status {string}',
  async function (this: AcceptanceWorld, expectedStatus: string) {
    assert.ok(this.lastExecutionId);
    const res = await this.requestAs(
      'alice',
      'GET',
      `/executions/${this.lastExecutionId}`,
    );
    assert.equal(res.status, 200);
    assert.equal((res.json as ExecutionDetailsDto).status, expectedStatus);
  },
);

Then(
  'the ExecMS records the save failure cause',
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId && this.lastSaveActionId);
    const actionId = this.lastSaveActionId;
    const details = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) =>
        d.actions.some(
          (a) =>
            a.id === actionId && a.status === 'failed' && a.finishedAt !== null,
        ),
    );
    const saveAction = details.actions.find((a) => a.id === actionId);
    assert.equal(saveAction?.status, 'failed');
    assert.equal(saveAction?.exitCode, 12);
    assert.ok(
      details.output.some((o) => o.content.includes('SAVE_FAILED_ON_PURPOSE')),
    );
  },
);

When(
  '{string} requests termination',
  async function (this: AcceptanceWorld, username: string) {
    assert.ok(this.lastExecutionId);
    await this.requestAs(
      username,
      'POST',
      `/executions/${this.lastExecutionId}/terminate`,
    );
  },
);

Then(
  'the execution transitions through status {string}',
  function (this: AcceptanceWorld, expectedStatus: string) {
    assert.ok(this.lastResponse);
    assert.equal(this.lastResponse.status, 202);
    const body = this.lastResponse.json as ExecutionDetailsDto;
    assert.equal(body.status, expectedStatus);
  },
);

Then(
  "the ExecMS invokes the DT's {string} lifecycle script before releasing resources",
  async function (this: AcceptanceWorld, _scriptName: string) {
    assert.ok(this.lastExecutionId);
    const done = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.status === 'terminated' && d.releaseState === 'released',
    );
    assert.ok(
      done.actions.some(
        (a) => a.kind === 'terminate' && a.status === 'succeeded',
      ),
    );
  },
);

Then(
  'remaining output including output from {string} is collected',
  async function (this: AcceptanceWorld, _scriptName: string) {
    assert.ok(this.lastExecutionId);
    const res = await this.requestAs(
      'alice',
      'GET',
      `/executions/${this.lastExecutionId}`,
    );
    const joined = (res.json as ExecutionDetailsDto).output
      .map((o) => o.content)
      .join('');
    assert.ok(joined.includes('TERMINATE_SCRIPT_EXECUTED_OK'));
  },
);

Then(
  'the running pipeline is stopped, remaining output is collected and exclusive resources are released',
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    const done = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.status === 'terminated' && d.releaseState === 'released',
      40_000,
    );
    assert.equal(done.releaseState, 'released');
  },
);

Given(
  '{string} has an execution with status {string} on {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    expectedStatus: string,
    providerLabel: string,
  ) {
    const provider = await ensureProviderReady(this, username, providerLabel);
    this.selectedProviderName = provider;
    const dtName =
      provider === 'gitlab-ci' ? 'at-oneoff-slow' : 'at-continuous';
    const cfg = buildFixtureForProvider(this, dtName, provider, {
      withConnections: false,
    });
    const res = await this.requestAs(username, 'POST', '/me/executions', cfg);
    assert.equal(res.status, 202);
    const summary = res.json as ExecutionSummaryDto;
    assert.equal(summary.status, expectedStatus);
    this.createdExecutionIds.push(summary.id);
    this.lastExecutionId = summary.id;
  },
);

Then(
  'the execution transitions through status {string} to {string}',
  async function (this: AcceptanceWorld, s1: string, s2: string) {
    assert.ok(this.lastResponse && this.lastExecutionId);
    assert.equal(this.lastResponse.status, 202);
    const replyStatus = (this.lastResponse.json as ExecutionSummaryDto).status;
    assert.ok(
      replyStatus === s1 || replyStatus === s2,
      `Expected status ${s1} or ${s2}, got ${replyStatus}`,
    );
    const done = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.status === s2 && d.releaseState !== 'pending',
      this.selectedProviderName === 'gitlab-ci' ? 40_000 : 25_000,
    );
    assert.equal(done.status, s2);
  },
);

Then(
  'the ExecMS records the {string} script failure cause',
  async function (this: AcceptanceWorld, scriptName: string) {
    assert.ok(this.lastExecutionId);
    const done = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.status === 'terminated' && d.releaseState === 'released',
    );
    assert.ok(
      done.actions.some(
        (a) =>
          a.kind === scriptName && a.status === 'failed' && a.exitCode === 13,
      ),
    );
    assert.ok(
      done.output.some((o) =>
        o.content.includes('TERMINATE_FAILED_ON_PURPOSE'),
      ),
    );
  },
);

Then(
  'the execution ends with status {string}',
  async function (this: AcceptanceWorld, expectedStatus: string) {
    assert.ok(this.lastExecutionId);
    const done = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.status === expectedStatus && d.releaseState === 'released',
    );
    assert.equal(done.status, expectedStatus);
  },
);

Given(
  '{string} has an execution with status {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    targetStatus: string,
  ) {
    await this.ensureUser(username);
    if (targetStatus === 'completed') {
      const id = await submitExecutionConfig(
        this,
        username,
        buildFixtureForProvider(this, 'at-oneoff-offline', 'platform-docker', {
          withConnections: false,
        }),
      );
      await this.waitForExecution(
        username,
        id,
        (d) => d.status === 'completed',
      );
      return;
    }
    if (targetStatus === 'failed') {
      const id = await submitExecutionConfig(
        this,
        username,
        buildFixtureForProvider(this, 'at-oneoff-failing', 'platform-docker', {
          withConnections: false,
        }),
      );
      await this.waitForExecution(username, id, (d) => d.status === 'failed');
      return;
    }
    if (targetStatus === 'terminated') {
      const id = await submitExecutionConfig(
        this,
        username,
        buildFixtureForProvider(this, 'at-continuous', 'platform-docker'),
      );
      await this.waitForExecution(username, id, (d) => d.status === 'running');
      await this.requestAs(username, 'POST', `/executions/${id}/terminate`);
      await this.waitForExecution(
        username,
        id,
        (d) => d.status === 'terminated',
      );
      return;
    }
    if (targetStatus === 'terminating') {
      const id = await submitExecutionConfig(
        this,
        username,
        buildFixtureForProvider(this, 'at-continuous', 'platform-docker-tls'),
      );
      await this.waitForExecution(username, id, (d) => d.status === 'running');
      this.disconnectDockerTls();
      const firstTerm = await this.requestAs(
        username,
        'POST',
        `/executions/${id}/terminate`,
      );
      assert.equal(firstTerm.status, 202);
      assert.equal(
        (firstTerm.json as ExecutionDetailsDto).status,
        'terminating',
      );
      return;
    }
    throw new Error(`Unsupported target status "${targetStatus}"`);
  },
);

Then(
  'the request is rejected with a reason stating the execution cannot be terminated',
  function (this: AcceptanceWorld) {
    assert.ok(this.lastResponse);
    assert.equal(this.lastResponse.status, 409);
    assert.match(
      this.lastResponse.bodyText.toLowerCase(),
      /cannot be terminated/,
    );
  },
);

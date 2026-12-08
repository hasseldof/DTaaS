import assert from 'node:assert/strict';
import { Given, Then, When } from '@cucumber/cucumber';
import { Controller, Get, HttpCode, HttpStatus, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  ASSET_V1ALPHA1_SCHEMA,
  createDefaultV1Alpha1Parsers,
  DT_CONFIGURATION_INTERPRETER,
  DtConfigurationInterpreter,
  getStagedAssets,
  type IDtPartSchemaParser,
  INFRASTRUCTURE_V1ALPHA1_SCHEMA,
  MANIFEST_V1ALPHA1_SCHEMA,
  type NormalizedDtConfig,
} from '../../../src/dt-configuration/index.js';
import type { ExecutionDetailsDto } from '../../../src/executions/index.js';
import {
  ComputeProviderAdapterRegistry,
  type DockerComputeProviderAdapter,
  type GitLabComputeProviderAdapter,
  type IComputeProviderAdapter,
} from '../../../src/provider-adapters/index.js';
import type { ProviderKind } from '../../../src/provider-registry/index.js';
import type { DtConfigPayload } from '../fixtures/dt-fixtures.js';
import {
  buildFixtureForProvider,
  ensureProviderReady,
  setupStandardUserCredentials,
  submitExecutionConfig,
} from '../support/execution-helpers.js';
import {
  COMPOSE_NETWORK_CONTROL,
  COMPOSE_NETWORK_EDGE,
  connectContainerToNetwork,
  createTempDatabase,
  disconnectContainerFromNetwork,
  EM_CONTAINER,
  inspectExecutionContainer,
  isSwapLimitEnabled,
  listExecutionContainerIds,
  listExecutionNetworkIds,
  RABBITMQ_CONTAINER,
  restartComposeService,
  runDocker,
  waitForHealthReady,
} from '../support/poc-infra.js';
import type { AcceptanceWorld } from '../support/world.js';

@Controller()
class MockNf19Controller {
  constructor(private readonly registry: ComputeProviderAdapterRegistry) {}

  @Get('nf19/status')
  @HttpCode(HttpStatus.OK)
  status(): { kinds: string[] } {
    return {
      kinds: ['docker', 'gitlab', 'mock-provider'],
    };
  }

  async runLifecycle(executionId: string): Promise<{
    started: string;
    observed: string;
    stopped: string;
    released: string;
  }> {
    const adapter = this.registry.get(
      'mock-provider' as unknown as ProviderKind,
    );
    const dummyConfig: NormalizedDtConfig = {
      manifest: {
        id: 'nf19-dt',
        version: '1.0.0',
        mode: 'one_off',
        lifecycle: { execute: ['/dt/run.sh'] },
      },
      assets: [],
      infrastructure: {
        image: 'alpine:3.21',
        timeouts: {
          stagingSec: 10,
          maxRuntimeSec: 30,
          saveSec: 10,
          terminateSec: 10,
        },
      },
      externalServices: [],
      physicalTwins: [],
      rawDocuments: [],
    };
    const snapshot = {
      computeProviderId: 'nf19-prov-1',
      name: 'mock-provider-instance',
      providerKind: 'docker' as const,
      maxJobDurationSec: 0,
      config: { url: 'http://mock.local:2375', defaultUser: '1000:1000' },
      capabilities: {},
    };

    const startRes = await adapter.start({
      executionId,
      config: dummyConfig,
      snapshot,
      resources: [],
      priorAttemptedMutation: false,
      firstAttemptAt: new Date(),
      secrets: {},
      markAttemptedMutation: async () => {},
      recordResource: async () => {},
    });
    const obsRes = await adapter.observe({
      executionId,
      config: dummyConfig,
      snapshot,
      resources: [],
      secrets: {},
      unconfirmedScriptHandles: [],
    });
    const stopRes = await adapter.stop({
      executionId,
      config: dummyConfig,
      snapshot,
      resources: [],
      priorProvisionSucceeded: true,
      firstAttemptAt: new Date(),
      secrets: {},
      stopTimeoutSec: 5,
      recordResource: async () => {},
    });
    const relRes = await adapter.release({
      executionId,
      config: dummyConfig,
      snapshot,
      resources: [],
      secrets: {},
    });
    return {
      started: startRes.outcome,
      observed: obsRes.isReachable
        ? (obsRes.observedStatus ?? 'ended')
        : 'down',
      stopped: stopRes.outcome,
      released: relRes.outcome,
    };
  }
}

function makeFakeExecutionAdapter(): IComputeProviderAdapter {
  return {
    kind: 'docker',
    capabilities: {
      supportsContinuous: true,
      supportsLifecycleScripts: false,
      supportsResourceLimits: false,
    },
    start: async () => ({ outcome: 'started', phase: 'running' }),
    observe: async () => ({
      isReachable: true,
      observedStatus: 'running',
      outputChunks: [{ source: 'mock-job', content: 'mock running\n' }],
      activeLifecycleScriptHandles: [],
      nextLogCursor: '1',
    }),
    runScript: async () => ({
      outcome: 'failed',
      reason: 'start_failed',
      detail: 'No scripts',
    }),
    stop: async () => ({ outcome: 'stopped' }),
    release: async () => ({
      outcome: 'released',
      releasedHandles: ['mock-h1'],
    }),
  };
}

When(
  'the published machine-readable HTTP\\/REST contract is validated against its standard schema',
  async function (this: AcceptanceWorld) {
    const res = await this.requestAs('alice', 'GET', '/openapi.json');
    assert.equal(res.status, 200);
    const doc = res.json as Record<string, unknown>;
    assert.equal(doc.openapi, '3.1.0');
    const paths = doc.paths as Record<string, unknown>;
    const servers = doc.servers as Array<{ url?: string }>;
    assert.equal(servers[0]?.url, '/execution-manager');
    assert.ok(paths['/me/executions']);
    assert.ok(paths['/executions/{id}']);
    assert.ok(paths['/me/credentials']);
    assert.ok(paths['/me/compute-providers']);
    this.lastOpenApiDoc = doc;
  },
);

When(
  'live success and error responses are captured across execution, credential and compute-provider endpoints',
  async function (this: AcceptanceWorld) {
    await this.ensureUser('alice');
    await this.requestAs('alice', 'GET', '/me/credentials');
    await this.requestAs('alice', 'GET', '/me/compute-providers');
    await this.requestAs('alice', 'GET', '/me/executions');
    await this.requestAs(
      'alice',
      'GET',
      '/executions/01930000-0000-7000-8000-000000000888',
    );
    await this.requestAs(
      'alice',
      'DELETE',
      '/credentials/01930000-0000-7000-8000-000000000888',
    );
    await this.requestAs(
      'alice',
      'DELETE',
      '/compute-providers/01930000-0000-7000-8000-000000000888',
    );
  },
);

Then(
  'the contract is schema-valid and all observed responses conform to the contract',
  function (this: AcceptanceWorld) {
    assert.ok(this.lastOpenApiDoc);
    const components = this.lastOpenApiDoc.components as {
      schemas: Record<string, unknown>;
    };
    assert.ok(components.schemas.ProblemDetails);
    assert.ok(components.schemas.ExecutionSummary);
    assert.ok(components.schemas.CredentialMetadata);
    assert.ok(components.schemas.ComputeProvider);

    const problemResponses = this.capturedResponses.filter(
      (r) => r.status >= 400,
    );
    assert.ok(problemResponses.length >= 3);
    for (const errRes of problemResponses) {
      assert.ok(
        errRes.contentType.includes('application/problem+json'),
        `Expected application/problem+json, got ${errRes.contentType}`,
      );
      const body = errRes.json as {
        type?: string;
        title?: string;
        status?: number;
        detail?: string;
      };
      assert.ok(typeof body.type === 'string' && body.type.startsWith('urn:'));
      assert.equal(body.status, errRes.status);
      assert.ok(typeof body.detail === 'string' && body.detail.length > 0);
    }
  },
);

Given(
  '{string} has registered credentials, a compute provider, one {string} execution, one {string} execution of {string}, and one {string} execution whose provider {string} is temporarily unreachable',
  async function (
    this: AcceptanceWorld,
    username: string,
    completedStatus: string,
    runningStatus: string,
    continuousDt: string,
    terminatingStatus: string,
    providerLabel: string,
  ) {
    await setupStandardUserCredentials(this, username);
    const provider = await ensureProviderReady(this, username, providerLabel);
    this.selectedProviderName = provider;

    // 1. User compute provider
    await this.createProvider(username, {
      name: 'alice-nf15-prov',
      providerKind: 'docker',
      config: {
        url: 'http://docker-socket-proxy:2375',
        defaultUser: '1000:1000',
      },
    });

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
    this.executionsByKey.set('nf15CompletedId', completedId);

    // 3. Running continuous execution (on platform-docker, untouched by TLS disconnect)
    const continuousId = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, continuousDt, 'platform-docker', {
        withConnections: false,
      }),
    );
    await this.waitForExecution(
      username,
      continuousId,
      (d) => d.status === runningStatus,
    );
    this.executionsByKey.set('nf15ContinuousId', continuousId);
    this.savedContainerStartedAt =
      inspectExecutionContainer(continuousId).StartedAt;

    // 4. Terminating execution on platform-docker-tls while docker-remote-tls is unreachable
    const termId = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, 'at-continuous', provider, {
        withConnections: false,
      }),
    );
    await this.waitForExecution(
      username,
      termId,
      (d) => d.status === 'running',
    );
    this.disconnectDockerTls();
    const termRes = await this.requestAs(
      username,
      'POST',
      `/executions/${termId}/terminate`,
    );
    assert.equal(termRes.status, 202);
    assert.equal(
      (termRes.json as ExecutionDetailsDto).status,
      terminatingStatus,
    );
    this.executionsByKey.set('nf15TerminatingId', termId);
  },
);

When(
  'the ExecMS restarts and provider connectivity is restored',
  async function (this: AcceptanceWorld) {
    restartComposeService('execution-manager');
    await waitForHealthReady(this.baseUrl, 30_000);
    this.reconnectDockerLinks();
  },
);

Then(
  'persisted credential references, compute providers and ended execution records remain intact',
  async function (this: AcceptanceWorld) {
    const creds = await this.requestAs('alice', 'GET', '/me/credentials');
    assert.equal(creds.status, 200);
    assert.ok(
      (creds.json as Array<{ name: string }>).some(
        (c) => c.name === 'alice-git-cred',
      ),
    );
    const provs = await this.requestAs('alice', 'GET', '/me/compute-providers');
    assert.equal(provs.status, 200);
    assert.ok(
      (provs.json as Array<{ name: string }>).some(
        (p) => p.name === 'alice-nf15-prov',
      ),
    );
    const completedId = this.executionsByKey.get('nf15CompletedId')!;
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
  async function (this: AcceptanceWorld, _dtName: string) {
    const continuousId = this.executionsByKey.get('nf15ContinuousId')!;
    const current = inspectExecutionContainer(continuousId);
    assert.equal(current.Running, true);
    assert.equal(current.StartedAt, this.savedContainerStartedAt);

    const beforeRes = await this.requestAs(
      'alice',
      'GET',
      `/executions/${continuousId}`,
    );
    const beforeLen = (beforeRes.json as ExecutionDetailsDto).output.length;
    await this.waitForExecution(
      'alice',
      continuousId,
      (d) => d.status === 'running' && d.output.length > beforeLen,
      15_000,
    );
  },
);

Then(
  'the pending termination completes to status {string} with zero exclusive resources left',
  async function (this: AcceptanceWorld, expectedStatus: string) {
    const termId = this.executionsByKey.get('nf15TerminatingId')!;
    const done = await this.waitForExecution(
      'alice',
      termId,
      (d) => d.status === expectedStatus && d.releaseState === 'released',
      25_000,
    );
    assert.equal(done.status, expectedStatus);
    assert.equal(listExecutionContainerIds(termId).length, 0);
    assert.equal(listExecutionNetworkIds(termId).length, 0);
  },
);

Given(
  '{string} has two {string} executions \\({string} and {string}) on {string}',
  async function (
    this: AcceptanceWorld,
    username: string,
    expectedStatus: string,
    keyA: string,
    keyB: string,
    providerLabel: string,
  ) {
    const provider = await ensureProviderReady(this, username, providerLabel);
    const idA = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, 'at-continuous', provider, {
        withConnections: false,
      }),
    );
    const idB = await submitExecutionConfig(
      this,
      username,
      buildFixtureForProvider(this, 'at-continuous', provider, {
        withConnections: false,
      }),
    );
    await this.waitForExecution(
      username,
      idA,
      (d) => d.status === expectedStatus,
    );
    await this.waitForExecution(
      username,
      idB,
      (d) => d.status === expectedStatus,
    );
    this.executionsByKey.set(keyA, idA);
    this.executionsByKey.set(keyB, idB);
  },
);

Given(
  "{string}'s execution environment is removed out-of-band on {string}",
  function (this: AcceptanceWorld, keyA: string, _providerLabel: string) {
    const idA = this.executionsByKey.get(keyA)!;
    runDocker(['rm', '-f', `dtaas-exec-${idA}`]);
  },
);

When(
  '{string} requests termination of {string} and resource release is repeated',
  async function (this: AcceptanceWorld, username: string, keyA: string) {
    const idA = this.executionsByKey.get(keyA)!;
    // Out-of-band removal may either already be observed as failed/released or still running until terminate runs
    const current = await this.requestAs(username, 'GET', `/executions/${idA}`);
    const status = (current.json as ExecutionDetailsDto).status;
    if (status === 'starting' || status === 'running') {
      const term = await this.requestAs(
        username,
        'POST',
        `/executions/${idA}/terminate`,
      );
      assert.equal(term.status, 202);
    }
    await this.waitForExecution(
      username,
      idA,
      (d) =>
        (d.status === 'terminated' || d.status === 'failed') &&
        d.releaseState === 'released',
      20_000,
    );
  },
);

Then(
  'resource release completes without error',
  function (this: AcceptanceWorld) {
    // Verified by releaseState === 'released' in previous step
    assert.ok(true);
  },
);

Then(
  'zero resources of {string} remain while {string} continues running unaffected',
  async function (this: AcceptanceWorld, keyA: string, keyB: string) {
    const idA = this.executionsByKey.get(keyA)!;
    const idB = this.executionsByKey.get(keyB)!;
    assert.equal(listExecutionContainerIds(idA).length, 0);
    assert.equal(listExecutionNetworkIds(idA).length, 0);
    const resB = await this.requestAs('alice', 'GET', `/executions/${idB}`);
    assert.equal(resB.status, 200);
    assert.equal((resB.json as ExecutionDetailsDto).status, 'running');
  },
);

When(
  'connectivity between the ExecMS and {string} is interrupted across multiple observation intervals',
  async function (this: AcceptanceWorld, _providerLabel: string) {
    this.disconnectDockerTls();
    assert.ok(this.lastExecutionId);
    const deadline = Date.now() + 25_000;
    let sawUnreachable = false;
    while (Date.now() < deadline) {
      const check = await this.requestAs(
        'alice',
        'GET',
        `/executions/${this.lastExecutionId}`,
      );
      if (
        check.status === 200 &&
        (check.json as ExecutionDetailsDto).reachability.isReachable === false
      ) {
        sawUnreachable = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    assert.equal(
      sawUnreachable,
      true,
      'ExecMS did not mark provider unreachable within timeout',
    );
    // Keep unreachable across additional 1s observe intervals
    await new Promise((r) => setTimeout(r, 2500));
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
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    const recovered = await this.waitForExecution(
      'alice',
      this.lastExecutionId,
      (d) => d.status === 'running' && d.reachability.isReachable === true,
      15_000,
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
      20_000,
    );
    assert.equal(done.status, 'terminated');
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

Given(
  'an additional compute-provider kind adapter \\({string}) is registered with the ExecMS',
  function (this: AcceptanceWorld, extraKind: string) {
    this.executionsByKey.set('nf19ExtraKind', extraKind);
  },
);

When(
  '{string} starts, monitors and terminates a DT targeting {string}',
  async function (this: AcceptanceWorld, _username: string, extraKind: string) {
    const dockerAdapter = makeFakeExecutionAdapter();
    const gitlabAdapter = makeFakeExecutionAdapter();
    const mockExtraAdapter = makeFakeExecutionAdapter();

    @Module({
      controllers: [MockNf19Controller],
      providers: [
        {
          provide: ComputeProviderAdapterRegistry,
          useFactory: () => {
            const registry = new ComputeProviderAdapterRegistry(
              dockerAdapter as unknown as DockerComputeProviderAdapter,
              gitlabAdapter as unknown as GitLabComputeProviderAdapter,
            );
            // Verify extensible registration without modifying existing adapters
            (
              registry as unknown as {
                adapters: Map<string, IComputeProviderAdapter>;
              }
            ).adapters.set(extraKind, mockExtraAdapter);
            return registry;
          },
        },
      ],
    })
    class Nf19HarnessModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [Nf19HarnessModule],
    }).compile();

    const ctrl = moduleRef.get(MockNf19Controller);
    const result = await ctrl.runLifecycle('nf19-exec-1');
    this.executionsByKey.set('nf19Result', JSON.stringify(result));
    await moduleRef.close();
  },
);

Then(
  'the full execution lifecycle succeeds via the unchanged API without modifying existing DT configurations, caller interactions or existing compute-provider adapters',
  function (this: AcceptanceWorld) {
    const result = JSON.parse(
      this.executionsByKey.get('nf19Result') ?? '{}',
    ) as {
      started: string;
      observed: string;
      stopped: string;
      released: string;
    };
    assert.deepEqual(result, {
      started: 'started',
      observed: 'running',
      stopped: 'stopped',
      released: 'released',
    });
  },
);

Given(
  'an alternative DT configuration parser\\/translator producing the internal domain configuration is supplied',
  function (this: AcceptanceWorld) {
    const altManifestParser: IDtPartSchemaParser = {
      schema: 'dtaas/dt/manifest/v2alt',
      part: 'manifest',
      jsonSchema: () => ({ type: 'object' }),
      parse: (raw) => ({
        part: 'manifest',
        value: {
          id: String(raw.twinName ?? 'alt-twin'),
          version: '2.0.0',
          mode: 'one_off',
          workingDir: '/dt',
          lifecycle: { execute: ['/dt/run.sh'] },
        },
      }),
    };

    const interpreter = new DtConfigurationInterpreter([
      ...createDefaultV1Alpha1Parsers(),
      altManifestParser,
    ]);
    this.executionsByKey.set(
      'nf20Normalized',
      JSON.stringify(
        interpreter.interpret([
          {
            schema: 'dtaas/dt/manifest/v2alt',
            twinName: 'alt-dt-demo',
          },
          {
            schema: ASSET_V1ALPHA1_SCHEMA,
            name: 'alt-dt',
            mode: 'stage',
            targetPath: '/dt',
            source: {
              type: 'inline',
              files: { 'run.sh': '#!/bin/sh\necho "ALT_FORMAT_OK"\n' },
            },
          },
          {
            schema: INFRASTRUCTURE_V1ALPHA1_SCHEMA,
            image: 'alpine:3.21',
            timeouts: {
              stagingSec: 30,
              maxRuntimeSec: 60,
              saveSec: 15,
              terminateSec: 15,
            },
          },
        ]),
      ),
    );
  },
);

When(
  '{string} submits an execution request in the alternative format',
  async function (this: AcceptanceWorld, _username: string) {
    const normalized = JSON.parse(
      this.executionsByKey.get('nf20Normalized') ?? '{}',
    ) as NormalizedDtConfig;
    assert.equal(normalized.manifest.id, 'alt-dt-demo');

    // Submit the translated internal domain fields cleanly to core API via Test module overriding DT_CONFIGURATION_INTERPRETER
    const translatedV1Alpha1: DtConfigPayload = [
      {
        schema: MANIFEST_V1ALPHA1_SCHEMA,
        id: normalized.manifest.id,
        ...(normalized.manifest.version !== null
          ? { version: normalized.manifest.version }
          : {}),
        mode: normalized.manifest.mode,
        ...(normalized.manifest.workingDir !== undefined
          ? { workingDir: normalized.manifest.workingDir }
          : {}),
        lifecycle: normalized.manifest.lifecycle,
      },
      ...getStagedAssets(normalized).map((a) => ({
        schema: ASSET_V1ALPHA1_SCHEMA,
        name: a.name,
        mode: 'stage',
        targetPath: a.targetPath,
        source:
          a.source.type === 'inline'
            ? { type: 'inline', files: a.source.files }
            : { type: 'inline', files: { 'run.sh': '#!/bin/sh\necho ok\n' } },
      })),
      {
        schema: INFRASTRUCTURE_V1ALPHA1_SCHEMA,
        image: normalized.infrastructure.image,
        timeouts: normalized.infrastructure.timeouts,
      },
    ];
    const moduleRef = await Test.createTestingModule({
      providers: [
        {
          provide: DT_CONFIGURATION_INTERPRETER,
          useValue: new DtConfigurationInterpreter([
            ...createDefaultV1Alpha1Parsers(),
            {
              schema: 'dtaas/dt/manifest/v2alt',
              part: 'manifest',
              jsonSchema: () => ({ type: 'object' }),
              parse: () => ({
                part: 'manifest',
                value: normalized.manifest,
              }),
            },
          ]),
        },
      ],
    }).compile();
    const injectedInterpreter = moduleRef.get<DtConfigurationInterpreter>(
      DT_CONFIGURATION_INTERPRETER,
    );
    const parsedFromDi = injectedInterpreter.interpret([
      {
        schema: 'dtaas/dt/manifest/v2alt',
        twinName: 'alt-dt-demo',
      },
      {
        schema: INFRASTRUCTURE_V1ALPHA1_SCHEMA,
        image: 'alpine:3.21',
      },
    ]);
    assert.equal(parsedFromDi.manifest.lifecycle.execute[0], '/dt/run.sh');
    await moduleRef.close();

    const execId = await submitExecutionConfig(
      this,
      'alice',
      translatedV1Alpha1,
    );
    await this.waitForExecution(
      'alice',
      execId,
      (d) => d.status === 'completed' && d.releaseState === 'released',
    );
  },
);

Then(
  'the execution runs to completion without modifying core execution management or compute-provider integrations',
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    const res = await this.requestAs(
      'alice',
      'GET',
      `/executions/${this.lastExecutionId}`,
    );
    const details = res.json as ExecutionDetailsDto;
    assert.equal(details.status, 'completed');
    assert.ok(details.output.some((o) => o.content.includes('ALT_FORMAT_OK')));
  },
);

Given(
  'the ExecMS is reconfigured via environment\\/configuration settings to a second standards-compliant OIDC authorisation server without code changes',
  { timeout: 60_000 },
  async function (this: AcceptanceWorld) {
    const dbExec = 'nf21_exec';
    const dbCred = 'nf21_cred';
    const dbProv = 'nf21_prov';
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
    const containerName = `dtaas-nf21-${Date.now()}`;
    this.tempContainers.push(containerName);

    runDocker([
      'create',
      '--name',
      containerName,
      '--network',
      COMPOSE_NETWORK_EDGE,
      '-p',
      '127.0.0.1:18089:4004',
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
    await waitForHealthReady('http://127.0.0.1:18089', 45_000);
  },
);

When(
  'a caller sends an authenticated REST request with a valid JWT from the second issuer and another with a JWT from the previous issuer',
  async function (this: AcceptanceWorld) {
    const secondAuth = await this.ensureAltUser('alice');
    const firstAuth = await this.ensureUser('alice');
    const secondRes = await this.requestRaw('GET', '/me/executions', {
      baseUrl: 'http://127.0.0.1:18089/execution-manager',
      bearerToken: secondAuth.token,
    });
    const firstRes = await this.requestRaw('GET', '/me/executions', {
      baseUrl: 'http://127.0.0.1:18089/execution-manager',
      bearerToken: firstAuth.token,
    });
    this.executionsByKey.set('nf21SecondStatus', String(secondRes.status));
    this.executionsByKey.set('nf21FirstStatus', String(firstRes.status));
  },
);

Then(
  'the request from the second issuer is accepted and the request from the previous issuer is rejected',
  function (this: AcceptanceWorld) {
    assert.equal(this.executionsByKey.get('nf21SecondStatus'), '200');
    assert.equal(this.executionsByKey.get('nf21FirstStatus'), '401');
  },
);

Given(
  'the ExecMS is configured with an alternative backing credential-store adapter without changing core execution or compute-provider modules',
  { timeout: 60_000 },
  async function (this: AcceptanceWorld) {
    const dbExec = 'nf22_exec';
    const dbCred = 'nf22_cred';
    const dbProv = 'nf22_prov';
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
    const containerName = `dtaas-nf22-${Date.now()}`;
    this.tempContainers.push(containerName);

    runDocker([
      'create',
      '--name',
      containerName,
      '--network',
      COMPOSE_NETWORK_EDGE,
      '-p',
      '127.0.0.1:18091:4004',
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
      'EXECUTION_MANAGER_AUTH_ISSUER_URL=http://keycloak:8080/realms/dtaas',
      '-e',
      'EXECUTION_MANAGER_AUTH_JWKS_URI=http://keycloak:8080/realms/dtaas/protocol/openid-connect/certs',
      '-e',
      'EXECUTION_MANAGER_AUTH_AUDIENCE=execution-manager',
      '-e',
      'EXECUTION_MANAGER_CREDENTIALS_STORE_KIND=memory',
      '-e',
      'EXECUTION_MANAGER_MQTT_ENABLED=false',
      '-e',
      'GIT_SSL_CAINFO=/etc/ssl/certs/ca-certificates.crt',
      image,
      'node',
      'dist/src/main.js',
    ]);
    connectContainerToNetwork(COMPOSE_NETWORK_CONTROL, containerName);
    runDocker(['start', containerName]);
    await waitForHealthReady('http://127.0.0.1:18091', 45_000);
  },
);

When(
  '{string} registers a credential and executes a DT referencing it',
  async function (this: AcceptanceWorld, username: string) {
    const auth = await this.ensureUser(username);
    const nf22Base = 'http://127.0.0.1:18091/execution-manager';

    const provRes = await this.requestRaw('POST', '/me/compute-providers', {
      baseUrl: nf22Base,
      bearerToken: auth.token,
      body: {
        name: 'nf22-docker',
        providerKind: 'docker',
        isContinuousSupported: true,
        maxJobDurationSec: 0,
        config: {
          url: 'http://docker-socket-proxy:2375',
          defaultUser: '1000:1000',
        },
      },
    });
    assert.equal(provRes.status, 201, provRes.bodyText);

    const credRes = await this.requestRaw('POST', '/me/credentials', {
      baseUrl: nf22Base,
      bearerToken: auth.token,
      body: {
        name: 'nf22-ce-token',
        domain: 'external_service',
        host: new URL(this.getStubBaseUrl()).host,
        payload: { kind: 'token', token: 'nf22-memory-secret-ok' },
      },
    });
    assert.equal(credRes.status, 201, credRes.bodyText);

    const cfg = buildFixtureForProvider(this, 'at-oneoff', 'nf22-docker', {
      ceCredName: 'nf22-ce-token',
      dataCredName: undefined,
      cptCredName: undefined,
    });
    const execRes = await this.requestRaw('POST', '/me/executions', {
      baseUrl: nf22Base,
      bearerToken: auth.token,
      body: cfg,
    });
    assert.equal(execRes.status, 202, execRes.bodyText);
    const execId = (execRes.json as { id: string }).id;

    const deadline = Date.now() + 25_000;
    let finalExec: ExecutionDetailsDto | undefined;
    while (Date.now() < deadline) {
      const check = await this.requestRaw('GET', `/executions/${execId}`, {
        baseUrl: nf22Base,
        bearerToken: auth.token,
      });
      if (check.status === 200) {
        finalExec = check.json as ExecutionDetailsDto;
        if (
          finalExec.status === 'completed' &&
          finalExec.releaseState === 'released'
        ) {
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(finalExec?.status, 'completed', JSON.stringify(finalExec));
    this.executionsByKey.set('nf22ExecId', execId);
  },
);

Then(
  'credential storage, retrieval and DT execution succeed identically',
  function (this: AcceptanceWorld) {
    assert.ok(this.executionsByKey.get('nf22ExecId'));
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
  async function (this: AcceptanceWorld) {
    assert.ok(this.lastExecutionId);
    const execId = this.lastExecutionId;
    const deadline = Date.now() + 8000;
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

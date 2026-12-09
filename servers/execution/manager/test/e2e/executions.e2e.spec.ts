import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import AppModule from '../../src/app.module.js';
import { OIDC_KEY_SET } from '../../src/auth/index.js';
import { CONFIG_SERVICE } from '../../src/config/config.interface.js';
import ConfigService from '../../src/config/config.service.js';
import {
  CREDENTIAL_PURGE_QUEUE,
  CREDENTIAL_READ_REPOSITORY,
  CREDENTIAL_UNIT_OF_WORK,
  EXECUTION_GRANT_READ_REPOSITORY,
  InMemorySecretStore,
  SECRET_STORE,
} from '../../src/credentials/index.js';
import {
  DATABASE_HEALTH_CHECKER,
  type IDatabaseHealthChecker,
} from '../../src/database/database.tokens.js';
import {
  EXECUTION_JOB_QUEUE,
  EXECUTION_READ_REPOSITORY,
  EXECUTION_UNIT_OF_WORK,
} from '../../src/executions/index.js';
import { configureExecutionManagerApp } from '../../src/main.js';
import {
  COMPUTE_PROVIDER_ADAPTER_REGISTRY,
  type IComputeProviderAdapter,
  type IComputeProviderAdapterRegistry,
  type IProviderCapabilitiesLookup,
  PROVIDER_CAPABILITIES_LOOKUP,
} from '../../src/provider-adapters/index.js';
import { COMPUTE_PROVIDER_REPOSITORY } from '../../src/provider-registry/index.js';
import InMemoryComputeProviderRepository from '../support/in-memory-compute-provider.repository.js';
import InMemoryCredentialPurgeQueue from '../support/in-memory-credential-purge.queue.js';
import InMemoryCredentialRepository, {
  InMemoryCredentialUnitOfWork,
  InMemoryExecutionGrantRepository,
} from '../support/in-memory-credential.repository.js';
import InMemoryExecutionRepository, {
  InMemoryExecutionUnitOfWork,
} from '../support/in-memory-execution.repository.js';
import InMemoryJobQueue from '../support/in-memory-job.queue.js';

const DT_YAML = `
schema: dtaas/dt/manifest/v1alpha1
id: e2e-twin
version: "1.0.0"
mode: continuous
lifecycle:
  execute: ["/dt/run.sh"]
  save: ["/dt/save.sh"]
---
schema: dtaas/dt/asset/v1alpha1
name: main
mode: stage
targetPath: /dt
source:
  type: inline
  files:
    run.sh: "echo hello"
---
schema: dtaas/dt/infrastructure/v1alpha1
image: alpine:3.20
`.trim();

describe('Executions & OpenAPI (e2e)', () => {
  let app: INestApplication;
  let execRepo: InMemoryExecutionRepository;
  let jobQueue: InMemoryJobQueue;
  let aliceJwt = '';
  let bobJwt = '';

  beforeAll(async () => {
    const keys = await generateKeyPair('RS256');
    const jwk = {
      ...(await exportJWK(keys.publicKey)),
      kid: 'exec-e2e-1',
      alg: 'RS256',
    };
    const keySet = createLocalJWKSet({ keys: [jwk] });

    process.env.EXECUTION_MANAGER_AUTH_MODE = 'oidc';
    process.env.EXECUTION_MANAGER_AUTH_ISSUER_URL = 'https://auth.example.org';
    process.env.EXECUTION_MANAGER_AUTH_AUDIENCE = 'execution-manager';
    process.env.EXECUTION_MANAGER_CREDENTIALS_STORE_KIND = 'memory';
    process.env.EXECUTION_MANAGER_MQTT_ENABLED = 'false';
    process.env.EXECUTION_MANAGER_ROUTE_PREFIX = 'execution-manager';

    aliceJwt = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'exec-e2e-1' })
      .setIssuer('https://auth.example.org')
      .setAudience('execution-manager')
      .setSubject('alice-sub')
      .setExpirationTime('10m')
      .sign(keys.privateKey);

    bobJwt = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'exec-e2e-1' })
      .setIssuer('https://auth.example.org')
      .setAudience('execution-manager')
      .setSubject('bob-sub')
      .setExpirationTime('10m')
      .sign(keys.privateKey);

    const config = new ConfigService();
    const credRepo = new InMemoryCredentialRepository();
    const grantRepo = new InMemoryExecutionGrantRepository();
    const purgeQueue = new InMemoryCredentialPurgeQueue();
    const credUow = new InMemoryCredentialUnitOfWork(
      credRepo,
      grantRepo,
      purgeQueue,
    );
    const provRepo = new InMemoryComputeProviderRepository();
    execRepo = new InMemoryExecutionRepository();
    jobQueue = new InMemoryJobQueue();
    const execUow = new InMemoryExecutionUnitOfWork(execRepo, jobQueue);

    const fakeDbHealth: IDatabaseHealthChecker = {
      checkAll: async () => ({
        executions: true,
        credentials: true,
        providers: true,
      }),
    };

    const fakeAdapter: IComputeProviderAdapter = {
      kind: 'docker',
      capabilities: {
        supportsContinuous: true,
        supportsLifecycleScripts: true,
        supportsResourceLimits: true,
      },
      start: async (ctx) => {
        await ctx.markAttemptedMutation();
        await ctx.recordResource('DOCKER_CONTAINER', `c-${ctx.executionId}`);
        return { outcome: 'started', phase: 'running' };
      },
      observe: async () => ({
        isReachable: true,
        observedStatus: 'running',
        outputChunks: [],
        activeLifecycleScriptHandles: [],
      }),
      runScript: async () => ({
        outcome: 'completed',
        exitCode: 0,
        output: 'ok',
      }),
      stop: async () => ({ outcome: 'stopped' }),
      release: async (ctx) => ({
        outcome: 'released',
        releasedHandles: ctx.resources.map((r) => r.platformHandle),
      }),
    };
    const fakeAdapterReg: IComputeProviderAdapterRegistry = {
      get: () => fakeAdapter,
    };
    const fakeCapabilitiesLookup: IProviderCapabilitiesLookup = {
      getCapabilities: () => fakeAdapter.capabilities,
    };

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ConfigService)
      .useValue(config)
      .overrideProvider(CONFIG_SERVICE)
      .useValue(config)
      .overrideProvider(DATABASE_HEALTH_CHECKER)
      .useValue(fakeDbHealth)
      .overrideProvider(OIDC_KEY_SET)
      .useValue(keySet)
      .overrideProvider(SECRET_STORE)
      .useValue(new InMemorySecretStore())
      .overrideProvider(CREDENTIAL_READ_REPOSITORY)
      .useValue(credRepo)
      .overrideProvider(EXECUTION_GRANT_READ_REPOSITORY)
      .useValue(grantRepo)
      .overrideProvider(CREDENTIAL_UNIT_OF_WORK)
      .useValue(credUow)
      .overrideProvider(CREDENTIAL_PURGE_QUEUE)
      .useValue(purgeQueue)
      .overrideProvider(COMPUTE_PROVIDER_REPOSITORY)
      .useValue(provRepo)
      .overrideProvider(EXECUTION_READ_REPOSITORY)
      .useValue(execRepo)
      .overrideProvider(EXECUTION_UNIT_OF_WORK)
      .useValue(execUow)
      .overrideProvider(EXECUTION_JOB_QUEUE)
      .useValue(jobQueue)
      .overrideProvider(COMPUTE_PROVIDER_ADAPTER_REGISTRY)
      .useValue(fakeAdapterReg)
      .overrideProvider(PROVIDER_CAPABILITIES_LOOKUP)
      .useValue(fakeCapabilitiesLookup)
      .compile();

    app = moduleRef.createNestApplication();
    configureExecutionManagerApp(app, config);
    await app.init();
  }, 15_000);

  afterAll(async () => {
    await app?.close();
  });

  it('serves authenticated OpenAPI 3.1, runs YAML start/save/terminate/FR24/NF3/FR28 over HTTP', async () => {
    const server = app.getHttpServer();
    const aliceHeaders = { Authorization: `Bearer ${aliceJwt}` };
    const bobHeaders = { Authorization: `Bearer ${bobJwt}` };

    await request(server).get('/execution-manager/openapi.json').expect(401);
    const specRes = await request(server)
      .get('/execution-manager/openapi.json')
      .set(aliceHeaders)
      .expect(200);
    expect(specRes.body.openapi).toBe('3.1.0');
    expect(specRes.body.components.schemas.DtConfiguration).toBeDefined();
    expect(
      specRes.body.components.schemas.CreateCredentialRequest.properties.payload
        .oneOf,
    ).toHaveLength(4);
    expect(
      specRes.body.components.schemas.CreateComputeProviderRequest
        .additionalProperties,
    ).toBe(false);
    expect(
      specRes.body.components.schemas.CreateComputeProviderRequest.required,
    ).toEqual(expect.arrayContaining(['name', 'providerKind', 'config']));
    expect(
      specRes.body.components.schemas.CreateComputeProviderRequest.required,
    ).not.toContain('os');

    // Register Alice's Docker compute provider
    const cpRes = await request(server)
      .post('/execution-manager/me/compute-providers')
      .set(aliceHeaders)
      .send({
        name: 'alice-docker',
        providerKind: 'docker',
        os: 'linux',
        arch: 'amd64',
        capabilities: {},
        config: { url: 'http://docker:2375' },
      })
      .expect(201);
    const providerId = cpRes.body.id as string;

    // Start execution with raw application/yaml
    const startRes = await request(server)
      .post('/execution-manager/me/executions')
      .set(aliceHeaders)
      .set('Content-Type', 'application/yaml')
      .send(DT_YAML)
      .expect(202);
    const execId = startRes.body.id as string;
    expect(startRes.headers.location).toBe(
      `/execution-manager/executions/${execId}`,
    );
    expect(startRes.body.status).toBe('starting');

    // Bob cannot view Alice's execution (NF3 404)
    await request(server)
      .get(`/execution-manager/executions/${execId}`)
      .set(bobHeaders)
      .expect(404);

    // List endpoints and paged output query parameters
    const listMine = await request(server)
      .get('/execution-manager/me/executions')
      .set(aliceHeaders)
      .expect(200);
    expect(listMine.body).toHaveLength(1);
    const listAll = await request(server)
      .get('/execution-manager/executions')
      .set(aliceHeaders)
      .expect(200);
    expect(listAll.body).toHaveLength(1);
    await request(server)
      .get(`/execution-manager/executions/${execId}?outputAfterId=abc`)
      .set(aliceHeaders)
      .expect(400);

    // FR28: deleting in-use compute provider fails with 409 Conflict
    await request(server)
      .delete(`/execution-manager/compute-providers/${providerId}`)
      .set(aliceHeaders)
      .expect(409);

    // Process provision -> running
    await jobQueue.drainAll();
    const runRes = await request(server)
      .get(`/execution-manager/executions/${execId}`)
      .set(aliceHeaders)
      .expect(200);
    expect(runRes.body.status).toBe('running');

    // Request save (202), process it
    await request(server)
      .post(`/execution-manager/executions/${execId}/save`)
      .set(aliceHeaders)
      .expect(202);
    await jobQueue.drainAll();

    // Terminate (202) -> second terminate hits FR24 409 Conflict
    const termRes = await request(server)
      .post(`/execution-manager/executions/${execId}/terminate`)
      .set(aliceHeaders)
      .expect(202);
    expect(termRes.body.status).toBe('terminating');

    await request(server)
      .post(`/execution-manager/executions/${execId}/terminate`)
      .set(aliceHeaders)
      .expect(409);
  });

  it('rejects a DT configuration URI with embedded credentials as 400 validation_failed without echoing it', async () => {
    const res = await request(app.getHttpServer())
      .post('/execution-manager/me/executions')
      .set('Authorization', `Bearer ${aliceJwt}`)
      .set('Content-Type', 'application/yaml')
      .send(
        `${DT_YAML}
---
schema: dtaas/dt/external-service/v1alpha1
name: broker
endpoint: mqtt://dt:E2E-URI-SECRET@broker.example.org:1883`,
      )
      .expect(400);

    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body.type).toBe('urn:dtaas:error:validation_failed');
    expect(res.body.issues).toEqual([
      expect.objectContaining({
        path: 'documents[3].endpoint',
        message: expect.stringContaining('embedded credentials'),
      }),
    ]);
    expect(JSON.stringify(res.body)).not.toContain('E2E-URI-SECRET');
  });
});

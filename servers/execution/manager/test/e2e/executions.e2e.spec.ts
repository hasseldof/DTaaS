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
  CREDENTIAL_REPOSITORY,
  InMemorySecretStore,
  SECRET_STORE,
} from '../../src/credentials/index.js';
import {
  DATABASE_HEALTH_CHECKER,
  type IDatabaseHealthChecker,
} from '../../src/database/database.tokens.js';
import {
  EXECUTION_FACT_RECORDER,
  EXECUTION_JOB_QUEUE,
  EXECUTION_REPOSITORY,
} from '../../src/executions/index.js';
import { configureExecutionManagerApp } from '../../src/main.js';
import {
  COMPUTE_PROVIDER_ADAPTER_REGISTRY,
  type IComputeProviderAdapter,
  type IComputeProviderAdapterRegistry,
} from '../../src/provider-adapters/index.js';
import { COMPUTE_PROVIDER_REPOSITORY } from '../../src/provider-registry/index.js';
import InMemoryComputeProviderRepository from '../support/in-memory-compute-provider.repository.js';
import InMemoryCredentialPurgeQueue from '../support/in-memory-credential-purge.queue.js';
import InMemoryCredentialRepository from '../support/in-memory-credential.repository.js';
import InMemoryExecutionRepository from '../support/in-memory-execution.repository.js';
import InMemoryJobQueue from '../support/in-memory-job.queue.js';

const DT_YAML = `
schemaVersion: "0.1-alpha"
metadata:
  dtId: e2e-twin
  version: "1.0.0"
assets:
  items:
    - name: main
      assetType: dt
      mode: stage
      mountPath: /dt
      store:
        type: inline
        files:
          run.sh: "echo hello"
  lifecycle:
    execute: ["/dt/run.sh"]
    save: ["/dt/save.sh"]
infrastructure:
  platform: DOCKER
  mode: CONTINUOUS
  runtimeImage: alpine:3.20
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
    const provRepo = new InMemoryComputeProviderRepository();
    execRepo = new InMemoryExecutionRepository();
    jobQueue = new InMemoryJobQueue();
    execRepo.setJobQueue(jobQueue);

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
      .overrideProvider(CREDENTIAL_REPOSITORY)
      .useValue(credRepo)
      .overrideProvider(CREDENTIAL_PURGE_QUEUE)
      .useValue(new InMemoryCredentialPurgeQueue())
      .overrideProvider(COMPUTE_PROVIDER_REPOSITORY)
      .useValue(provRepo)
      .overrideProvider(EXECUTION_REPOSITORY)
      .useValue(execRepo)
      .overrideProvider(EXECUTION_FACT_RECORDER)
      .useValue(execRepo)
      .overrideProvider(EXECUTION_JOB_QUEUE)
      .useValue(jobQueue)
      .overrideProvider(COMPUTE_PROVIDER_ADAPTER_REGISTRY)
      .useValue(fakeAdapterReg)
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
});

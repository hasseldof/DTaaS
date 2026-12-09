import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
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
  EXECUTION_READ_REPOSITORY,
  EXECUTION_UNIT_OF_WORK,
} from '../../src/executions/index.js';
import {
  DATABASE_HEALTH_CHECKER,
  type IDatabaseHealthChecker,
} from '../../src/database/database.tokens.js';
import { configureExecutionManagerApp } from '../../src/main.js';
import { COMPUTE_PROVIDER_REPOSITORY } from '../../src/provider-registry/index.js';
import InMemoryComputeProviderRepository from '../support/in-memory-compute-provider.repository.js';
import InMemoryCredentialRepository, {
  InMemoryCredentialUnitOfWork,
  InMemoryExecutionGrantRepository,
} from '../support/in-memory-credential.repository.js';
import InMemoryExecutionRepository, {
  InMemoryExecutionUnitOfWork,
} from '../support/in-memory-execution.repository.js';
import InMemoryCredentialPurgeQueue from '../support/in-memory-credential-purge.queue.js';

describe('Credentials & Compute Providers (e2e)', () => {
  let app: INestApplication;
  let aliceJwt = '';
  let bobJwt = '';
  let credRepo: InMemoryCredentialRepository;
  let provRepo: InMemoryComputeProviderRepository;

  beforeAll(async () => {
    const keys = await generateKeyPair('RS256');
    const jwk = {
      ...(await exportJWK(keys.publicKey)),
      kid: 'cp-1',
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
      .setProtectedHeader({ alg: 'RS256', kid: 'cp-1' })
      .setIssuer('https://auth.example.org')
      .setAudience('execution-manager')
      .setSubject('alice-sub')
      .setExpirationTime('10m')
      .sign(keys.privateKey);

    bobJwt = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'cp-1' })
      .setIssuer('https://auth.example.org')
      .setAudience('execution-manager')
      .setSubject('bob-sub')
      .setExpirationTime('10m')
      .sign(keys.privateKey);

    const config = new ConfigService();
    credRepo = new InMemoryCredentialRepository();
    const grantRepo = new InMemoryExecutionGrantRepository();
    const purgeQueue = new InMemoryCredentialPurgeQueue();
    const credUow = new InMemoryCredentialUnitOfWork(
      credRepo,
      grantRepo,
      purgeQueue,
    );
    provRepo = new InMemoryComputeProviderRepository();
    const execRepo = new InMemoryExecutionRepository();
    const execUow = new InMemoryExecutionUnitOfWork(execRepo);
    const fakeDbHealth: IDatabaseHealthChecker = {
      checkAll: async () => ({
        executions: true,
        credentials: true,
        providers: true,
      }),
    };

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ConfigService)
      .useValue(config)
      .overrideProvider(CONFIG_SERVICE)
      .useValue(config)
      .overrideProvider(DATABASE_HEALTH_CHECKER)
      .useValue(fakeDbHealth)
      .overrideProvider(OIDC_KEY_SET)
      .useValue(keySet)
      .overrideProvider(CREDENTIAL_READ_REPOSITORY)
      .useValue(credRepo)
      .overrideProvider(EXECUTION_GRANT_READ_REPOSITORY)
      .useValue(grantRepo)
      .overrideProvider(CREDENTIAL_UNIT_OF_WORK)
      .useValue(credUow)
      .overrideProvider(CREDENTIAL_PURGE_QUEUE)
      .useValue(purgeQueue)
      .overrideProvider(SECRET_STORE)
      .useValue(new InMemorySecretStore())
      .overrideProvider(COMPUTE_PROVIDER_REPOSITORY)
      .useValue(provRepo)
      .overrideProvider(EXECUTION_READ_REPOSITORY)
      .useValue(execRepo)
      .overrideProvider(EXECUTION_UNIT_OF_WORK)
      .useValue(execUow)
      .compile();

    app = moduleRef.createNestApplication();
    configureExecutionManagerApp(app, config);
    await app.init();
  }, 15_000);

  afterAll(async () => {
    await app?.close();
  });

  it('exercises FR25-FR29, NF5, NF6 and NF8 across Alice and Bob via REST', async () => {
    const secretSentinel = 'SECRET-ALICE-DOCKER-99';

    // Alice enrols a compute_provider credential
    const credRes = await request(app.getHttpServer())
      .post('/execution-manager/me/credentials')
      .set('Authorization', `Bearer ${aliceJwt}`)
      .send({
        name: 'alice-docker-cert',
        domain: 'compute_provider',
        payload: { kind: 'token', token: secretSentinel },
      })
      .expect(201);

    expect(credRes.headers.location).toBe(
      `/execution-manager/credentials/${credRes.body.id}`,
    );
    expect(JSON.stringify(credRes.body)).not.toContain(secretSentinel);
    expect(credRes.body.secretRef).toBeUndefined();

    // Alice registers a Docker compute provider referencing that credential
    const provRes = await request(app.getHttpServer())
      .post('/execution-manager/me/compute-providers')
      .set('Authorization', `Bearer ${aliceJwt}`)
      .send({
        name: 'alice-docker',
        providerKind: 'docker',
        config: { url: 'https://docker.alice.internal:2376' },
        credentialMetadataId: credRes.body.id,
      })
      .expect(201);

    expect(provRes.headers.location).toBe(
      `/execution-manager/compute-providers/${provRes.body.id}`,
    );
    expect(provRes.body.config.defaultUser).toBe('1000:1000');

    // Bob cannot view or mutate Alice's credential or compute provider (404 anti-enumeration, NF5/NF6)
    await request(app.getHttpServer())
      .get(`/execution-manager/credentials/${credRes.body.id}`)
      .set('Authorization', `Bearer ${bobJwt}`)
      .expect(404);
    await request(app.getHttpServer())
      .get(`/execution-manager/compute-providers/${provRes.body.id}`)
      .set('Authorization', `Bearer ${bobJwt}`)
      .expect(404);

    // FR29: Deleting credential referenced by compute provider returns 409 RFC 9457 Problem Details
    // (proves CredentialsModule -> ProviderRegistryPersistenceModule DI wiring resolves cleanly)
    const blockedDel = await request(app.getHttpServer())
      .delete(`/execution-manager/credentials/${credRes.body.id}`)
      .set('Authorization', `Bearer ${aliceJwt}`)
      .expect(409);

    expect(blockedDel.headers['content-type']).toContain(
      'application/problem+json',
    );
    expect(blockedDel.body.type).toBe('urn:dtaas:error:conflict');

    // Rotate secret kind mismatch returns 422 Problem Details without secret leak
    const badRotate = await request(app.getHttpServer())
      .put(`/execution-manager/credentials/${credRes.body.id}/secret`)
      .set('Authorization', `Bearer ${aliceJwt}`)
      .send({
        payload: {
          kind: 'basic',
          username: 'u',
          password: 'ANOTHER-SECRET-VALUE',
        },
      })
      .expect(422);
    expect(JSON.stringify(badRotate.body)).not.toContain(
      'ANOTHER-SECRET-VALUE',
    );

    // Remove compute provider first (204), then delete credential (200)
    await request(app.getHttpServer())
      .delete(`/execution-manager/compute-providers/${provRes.body.id}`)
      .set('Authorization', `Bearer ${aliceJwt}`)
      .expect(204);

    const deletedCred = await request(app.getHttpServer())
      .delete(`/execution-manager/credentials/${credRes.body.id}`)
      .set('Authorization', `Bearer ${aliceJwt}`)
      .expect(200);
    expect(deletedCred.body.purgeState).toBe('queued');
  });

  it('rejects a provider URL with embedded credentials as 400 Problem Details without echoing it', async () => {
    const res = await request(app.getHttpServer())
      .post('/execution-manager/me/compute-providers')
      .set('Authorization', `Bearer ${aliceJwt}`)
      .send({
        name: 'alice-docker-userinfo',
        providerKind: 'docker',
        config: { url: 'https://ops:E2E-URL-SECRET@docker.example.org:2376' },
      })
      .expect(400);

    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body.type).toBe('urn:dtaas:error:bad_request');
    expect(res.body.detail).toContain('embedded credentials');
    expect(JSON.stringify(res.body)).not.toContain('E2E-URL-SECRET');
  });
});

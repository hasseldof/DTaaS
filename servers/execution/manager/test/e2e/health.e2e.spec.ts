import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { Controller, Get, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  createLocalJWKSet,
  errors,
  exportJWK,
  generateKeyPair,
  type JWTVerifyGetKey,
  SignJWT,
} from 'jose';
import request from 'supertest';
import AppModule from '../../src/app.module.js';
import {
  type CallerIdentity,
  CurrentCaller,
  OIDC_KEY_SET,
} from '../../src/auth/index.js';
import { CONFIG_SERVICE } from '../../src/config/config.interface.js';
import ConfigService from '../../src/config/config.service.js';
import {
  DATABASE_HEALTH_CHECKER,
  type IDatabaseHealthChecker,
} from '../../src/database/database.tokens.js';
import { configureExecutionManagerApp } from '../../src/main.js';

@Controller('probe-auth')
class ProbeAuthController {
  @Get()
  whoami(@CurrentCaller() caller: CallerIdentity) {
    return { sub: caller.sub };
  }
}

describe('Health & Auth Guard (e2e)', () => {
  let app: INestApplication;
  let dbHealthy = true;
  let jwksReachable = true;
  let validJwt = '';

  beforeAll(async () => {
    const keys = await generateKeyPair('RS256');
    const jwk = {
      ...(await exportJWK(keys.publicKey)),
      kid: 'e2e-1',
      alg: 'RS256',
    };
    const localKeySet = createLocalJWKSet({ keys: [jwk] });
    const keySet: JWTVerifyGetKey = async (header, token) => {
      if (!jwksReachable) throw new errors.JWKSTimeout();
      return localKeySet(header, token);
    };

    process.env.EXECUTION_MANAGER_AUTH_MODE = 'oidc';
    process.env.EXECUTION_MANAGER_AUTH_ISSUER_URL = 'https://auth.example.org';
    process.env.EXECUTION_MANAGER_AUTH_AUDIENCE = 'execution-manager';
    process.env.EXECUTION_MANAGER_CREDENTIALS_STORE_KIND = 'memory';
    process.env.EXECUTION_MANAGER_MQTT_ENABLED = 'false';
    process.env.EXECUTION_MANAGER_ROUTE_PREFIX = 'execution-manager';

    validJwt = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'e2e-1' })
      .setIssuer('https://auth.example.org')
      .setAudience('execution-manager')
      .setSubject('alice-e2e')
      .setExpirationTime('5m')
      .sign(keys.privateKey);

    const config = new ConfigService();
    const fakeDbHealth: IDatabaseHealthChecker = {
      checkAll: async () => ({
        executions: dbHealthy,
        credentials: true,
        providers: true,
      }),
    };

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [ProbeAuthController],
    })
      .overrideProvider(ConfigService)
      .useValue(config)
      .overrideProvider(CONFIG_SERVICE)
      .useValue(config)
      .overrideProvider(DATABASE_HEALTH_CHECKER)
      .useValue(fakeDbHealth)
      .overrideProvider(OIDC_KEY_SET)
      .useValue(keySet)
      .compile();

    app = moduleRef.createNestApplication();
    configureExecutionManagerApp(app, config);
    await app.init();
  }, 15_000);

  afterAll(async () => {
    await app?.close();
  });

  it('serves /health/live unauthenticated at root and excludes it from route prefix', async () => {
    await request(app.getHttpServer())
      .get('/health/live')
      .expect(200)
      .expect({ status: 'ok' });

    await request(app.getHttpServer())
      .get('/execution-manager/health/live')
      .set('Authorization', `Bearer ${validJwt}`)
      .expect(404);
  });

  it('returns 200 on /health/ready when healthy and 503 Problem Details when unhealthy', async () => {
    dbHealthy = true;
    await request(app.getHttpServer())
      .get('/health/ready')
      .expect(200)
      .expect({
        status: 'ready',
        checks: {
          executions: true,
          credentials: true,
          providers: true,
          secretStore: true,
        },
      });

    dbHealthy = false;
    const failed = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(503);

    expect(failed.headers['content-type']).toContain(
      'application/problem+json',
    );
    expect(failed.body).toEqual({
      type: 'urn:dtaas:error:service_unavailable',
      title: 'Service Unavailable',
      status: 503,
      detail: 'Service dependencies are not ready: executions',
    });
  });

  it('enforces Bearer JWT globally on protected endpoints with 401 WWW-Authenticate', async () => {
    const unauth = await request(app.getHttpServer())
      .get('/execution-manager/probe-auth')
      .set('X-Forwarded-User', 'alice')
      .expect(401);

    expect(unauth.headers['www-authenticate']).toBe(
      'Bearer error="invalid_token"',
    );
    expect(unauth.headers['content-type']).toContain(
      'application/problem+json',
    );

    await request(app.getHttpServer())
      .get('/execution-manager/probe-auth')
      .set('Authorization', `Bearer ${validJwt}`)
      .expect(200)
      .expect({ sub: 'alice-e2e' });
  });

  it('answers 503 Problem Details without WWW-Authenticate while the JWKS cannot be fetched', async () => {
    jwksReachable = false;
    try {
      const res = await request(app.getHttpServer())
        .get('/execution-manager/probe-auth')
        .set('Authorization', `Bearer ${validJwt}`)
        .expect(503);

      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(res.headers['www-authenticate']).toBeUndefined();
      expect(res.body.type).toBe('urn:dtaas:error:service_unavailable');
    } finally {
      jwksReachable = true;
    }
  });
});

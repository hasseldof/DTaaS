import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import AppModule from '../../src/app.module.js';
import { CONFIG_SERVICE } from '../../src/config/config.interface.js';
import ConfigService from '../../src/config/config.service.js';
import {
  DATABASE_HEALTH_CHECKER,
  type IDatabaseHealthChecker,
} from '../../src/database/database.tokens.js';
import { configureExecutionManagerApp } from '../../src/main.js';

describe('Health endpoints (e2e)', () => {
  let app: INestApplication;
  let dbHealthy = true;

  beforeAll(async () => {
    process.env.EXECUTION_MANAGER_AUTH_MODE = 'dev';
    process.env.EXECUTION_MANAGER_MQTT_ENABLED = 'false';
    process.env.EXECUTION_MANAGER_ROUTE_PREFIX = 'execution-manager';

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
    })
      .overrideProvider(ConfigService)
      .useValue(config)
      .overrideProvider(CONFIG_SERVICE)
      .useValue(config)
      .overrideProvider(DATABASE_HEALTH_CHECKER)
      .useValue(fakeDbHealth)
      .compile();

    app = moduleRef.createNestApplication();
    configureExecutionManagerApp(app, config);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves /health/live at root and excludes it from /execution-manager prefix', async () => {
    await request(app.getHttpServer())
      .get('/health/live')
      .expect(200)
      .expect({ status: 'ok' });

    await request(app.getHttpServer())
      .get('/execution-manager/health/live')
      .expect(404);
  });

  it('returns 200 on /health/ready when all checks pass and 503 Problem Details when a check fails', async () => {
    dbHealthy = true;
    await request(app.getHttpServer())
      .get('/health/ready')
      .expect(200)
      .expect({
        status: 'ready',
        checks: { executions: true, credentials: true, providers: true },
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
});

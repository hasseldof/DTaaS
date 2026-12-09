import { describe, expect, it } from '@jest/globals';
import {
  BadRequestException,
  UnauthorizedException,
  type ArgumentsHost,
} from '@nestjs/common';
import { AppError } from '../../../src/common/errors/app.error.js';
import {
  DomainValidationError,
  EntityConflictError,
  EntityForbiddenError,
  EntityNotFoundError,
} from '../../../src/common/errors/domain.error.js';
import ProblemDetailsFilter, {
  type ProblemDetailsBody,
} from '../../../src/common/errors/problem-details.filter.js';
import { SecretStoreUnavailableError } from '../../../src/credentials/credentials.errors.js';
import { DatabaseLockTimeoutError } from '../../../src/database/database.errors.js';

function createHttpHost() {
  const headers = new Map<string, string>();
  let statusCode = 0;
  let body: ProblemDetailsBody | undefined;

  const response = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    json(payload: ProblemDetailsBody) {
      body = payload;
    },
  };

  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;

  return {
    host,
    getResult: () => ({ statusCode, headers, body }),
  };
}

describe('ProblemDetailsFilter', () => {
  const filter = new ProblemDetailsFilter();

  it('formats AppError with RFC 9457 Problem Details and validation issues', () => {
    const { host, getResult } = createHttpHost();
    const error = new AppError('validation_failed', 'Invalid DT config', [
      { path: 'assets.items', code: 'invalid', message: 'Missing item' },
    ]);

    filter.catch(error, host);

    const result = getResult();
    expect(result.statusCode).toBe(400);
    expect(result.headers.get('content-type')).toBe('application/problem+json');
    expect(result.body).toEqual({
      type: 'urn:dtaas:error:validation_failed',
      title: 'Validation Failed',
      status: 400,
      detail: 'Invalid DT config',
      issues: [
        { path: 'assets.items', code: 'invalid', message: 'Missing item' },
      ],
    });
  });

  it('adds WWW-Authenticate header on 401 UnauthorizedException', () => {
    const { host, getResult } = createHttpHost();
    filter.catch(new UnauthorizedException('Missing bearer token'), host);

    const result = getResult();
    expect(result.statusCode).toBe(401);
    expect(result.headers.get('www-authenticate')).toBe(
      'Bearer error="invalid_token"',
    );
    expect(result.body).toEqual({
      type: 'urn:dtaas:error:unauthorized',
      title: 'Unauthorized',
      status: 401,
      detail: 'Missing bearer token',
    });
  });

  it('maps ConfigurationValidationError-shaped errors to 400 validation_failed', () => {
    const { host, getResult } = createHttpHost();
    const err = Object.assign(new Error('Unsupported schemaVersion'), {
      name: 'ConfigurationValidationError',
      issues: [
        {
          path: 'schemaVersion',
          code: 'unsupported_schema_version',
          message: 'Unsupported schemaVersion',
        },
      ],
    });

    filter.catch(err, host);

    const result = getResult();
    expect(result.statusCode).toBe(400);
    expect(result.body?.type).toBe('urn:dtaas:error:validation_failed');
    expect(result.body?.issues).toHaveLength(1);
  });

  it('maps array messages from Nest BadRequestException cleanly', () => {
    const { host, getResult } = createHttpHost();
    filter.catch(new BadRequestException(['first', 'second']), host);

    const result = getResult();
    expect(result.statusCode).toBe(400);
    expect(result.body?.detail).toBe('first; second');
  });

  it('maps DatabaseLockTimeoutError and domain errors to exact RFC 9457 Problem Details', () => {
    const cases = [
      {
        error: new DatabaseLockTimeoutError(),
        status: 503,
        type: 'urn:dtaas:error:service_unavailable',
        title: 'Service Unavailable',
        detail: 'Execution lock timed out; please retry shortly',
      },
      {
        error: new EntityNotFoundError('Execution was not found'),
        status: 404,
        type: 'urn:dtaas:error:not_found',
        title: 'Not Found',
        detail: 'Execution was not found',
      },
      {
        error: new EntityForbiddenError('Operation is forbidden'),
        status: 403,
        type: 'urn:dtaas:error:forbidden',
        title: 'Forbidden',
        detail: 'Operation is forbidden',
      },
      {
        error: new EntityConflictError('Credential is being deleted'),
        status: 409,
        type: 'urn:dtaas:error:conflict',
        title: 'Conflict',
        detail: 'Credential is being deleted',
      },
      {
        error: new DomainValidationError('Wrong credential host'),
        status: 400,
        type: 'urn:dtaas:error:bad_request',
        title: 'Bad Request',
        detail: 'Wrong credential host',
      },
    ];

    for (const c of cases) {
      const { host, getResult } = createHttpHost();
      filter.catch(c.error, host);

      const result = getResult();
      expect(result.statusCode).toBe(c.status);
      expect(result.headers.get('content-type')).toBe(
        'application/problem+json',
      );
      expect(result.body).toEqual({
        type: c.type,
        title: c.title,
        status: c.status,
        detail: c.detail,
      });
    }
  });

  it('maps SecretStoreUnavailableError to 503 service_unavailable', () => {
    const { host, getResult } = createHttpHost();
    filter.catch(new SecretStoreUnavailableError(), host);

    expect(getResult().statusCode).toBe(503);
    expect(getResult().body).toEqual({
      type: 'urn:dtaas:error:service_unavailable',
      title: 'Service Unavailable',
      status: 503,
      detail: 'Credential store is transiently unreachable',
    });
  });

  it('sanitizes unexpected errors as 500 internal_error without leaking secrets', () => {
    const { host, getResult } = createHttpHost();
    filter.catch(new Error('DB password=supersecret leaked'), host);

    const result = getResult();
    expect(result.statusCode).toBe(500);
    expect(result.body).toEqual({
      type: 'urn:dtaas:error:internal_error',
      title: 'Internal Server Error',
      status: 500,
      detail: 'An unexpected internal error occurred',
    });
  });
});

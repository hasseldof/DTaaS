import { describe, expect, it } from '@jest/globals';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import yamlBodyMiddleware, {
  MAX_YAML_BODY_BYTES,
} from '../../../src/common/middleware/yaml-body.middleware.js';

class MockRequest extends EventEmitter {
  headers: Record<string, string | undefined>;
  body?: unknown;

  constructor(contentType?: string) {
    super();
    this.headers = contentType ? { 'content-type': contentType } : {};
  }
}

function createMockResponse() {
  const headers = new Map<string, string>();
  let endedBody = '';
  const res = {
    statusCode: 200,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    end(payload?: string) {
      endedBody = payload ?? '';
    },
  };
  return {
    res: res as unknown as ServerResponse,
    getStatus: () => res.statusCode,
    getHeaders: () => headers,
    getBody: () => endedBody,
  };
}

describe('yamlBodyMiddleware', () => {
  it('passes non-YAML requests straight through without touching body', () => {
    const req = new MockRequest('application/json');
    const mockRes = createMockResponse();
    let nextCalled = false;

    yamlBodyMiddleware(req as unknown as IncomingMessage, mockRes.res, () => {
      nextCalled = true;
    });

    expect(nextCalled).toBe(true);
    expect(req.body).toBeUndefined();
  });

  it('buffers YAML payloads into req.body as UTF-8 string', () => {
    const req = new MockRequest('application/yaml; charset=utf-8');
    const mockRes = createMockResponse();
    let nextCalled = false;

    yamlBodyMiddleware(req as unknown as IncomingMessage, mockRes.res, () => {
      nextCalled = true;
    });

    req.emit(
      'data',
      Buffer.from('schema: dtaas/dt/manifest/v1alpha1\n', 'utf8'),
    );
    req.emit('end');

    expect(nextCalled).toBe(true);
    expect(req.body).toBe('schema: dtaas/dt/manifest/v1alpha1\n');
  });

  it('rejects payloads over 1 MiB with RFC 9457 413 Problem Details', () => {
    const req = new MockRequest('text/yaml');
    const mockRes = createMockResponse();
    let nextCalled = false;

    yamlBodyMiddleware(req as unknown as IncomingMessage, mockRes.res, () => {
      nextCalled = true;
    });

    req.emit('data', Buffer.alloc(MAX_YAML_BODY_BYTES + 1, 'a'));
    req.emit('end');

    expect(nextCalled).toBe(false);
    expect(mockRes.getStatus()).toBe(413);
    expect(mockRes.getHeaders().get('content-type')).toBe(
      'application/problem+json',
    );
    expect(JSON.parse(mockRes.getBody())).toEqual({
      type: 'urn:dtaas:error:payload_too_large',
      title: 'Payload Too Large',
      status: 413,
      detail: 'YAML request body exceeds 1 MiB limit',
    });
  });
});

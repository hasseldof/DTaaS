import { describe, expect, it } from '@jest/globals';
import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import AuthGuard from '../../../src/auth/auth.guard.js';
import type { ITokenVerifier } from '../../../src/auth/interfaces/token-verifier.interface.js';

function createContext(
  headers: Record<string, string | undefined>,
  isPublic = false,
) {
  const request: {
    headers: Record<string, string | undefined>;
    caller?: unknown;
  } = {
    headers,
  };
  const reflector = {
    getAllAndOverride: () => isPublic,
  } as unknown as Reflector;

  const ctx = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;

  return { reflector, ctx, request };
}

describe('AuthGuard', () => {
  const verifier: ITokenVerifier = {
    verifyBearerToken: async (jwt) => ({ sub: `verified:${jwt}` }),
  };

  it('allows @Public() routes without Authorization header', async () => {
    const { reflector, ctx } = createContext({}, true);
    const guard = new AuthGuard(reflector, verifier);

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('rejects missing/malformed headers and ignores X-Forwarded-User', async () => {
    const guard = new AuthGuard(createContext({}).reflector, verifier);

    const noAuth = createContext({ 'x-forwarded-user': 'alice' });
    await expect(guard.canActivate(noAuth.ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    const basicAuth = createContext({ authorization: 'Basic abc123' });
    await expect(guard.canActivate(basicAuth.ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('extracts Bearer token and attaches verified caller to request', async () => {
    const { reflector, ctx, request } = createContext({
      authorization: 'Bearer my-jwt-token',
      'x-forwarded-user': 'spoofed-user',
    });
    const guard = new AuthGuard(reflector, verifier);

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(request.caller).toEqual({ sub: 'verified:my-jwt-token' });
  });
});

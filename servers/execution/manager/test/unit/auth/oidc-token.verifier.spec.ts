import { afterEach, describe, expect, it } from '@jest/globals';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { UnauthorizedException } from '@nestjs/common';
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JSONWebKeySet,
} from 'jose';
import DefaultOidcClaimMapper from '../../../src/auth/default-oidc-claim.mapper.js';
import { IdentityProviderUnavailableError } from '../../../src/auth/index.js';
import OidcTokenVerifier from '../../../src/auth/oidc-token.verifier.js';
import type { IConfig } from '../../../src/config/config.interface.js';
import type { AuthSettings } from '../../../src/config/config.types.js';

function stubAuthConfig(overrides: Partial<AuthSettings> = {}): IConfig {
  const auth: AuthSettings = {
    mode: 'oidc',
    issuerUrl: 'https://auth.example.org/realms/dtaas',
    audience: 'execution-manager',
    clockSkewSec: 15,
    jwksCooldownSec: 30,
    devSub: 'dev-user',
    ...overrides,
  };
  return {
    getAuth: () => auth,
  } as unknown as IConfig;
}

describe('OidcTokenVerifier', () => {
  const servers: Server[] = [];
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(async () => {
    process.env.NODE_ENV = originalNodeEnv;
    await Promise.all(
      servers.splice(0).map(
        (srv) =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
          }),
      ),
    );
  });

  it('verifies valid RS256 and ES256 tokens and preserves non-Keycloak sub characters', async () => {
    const rsKeys = await generateKeyPair('RS256');
    const esKeys = await generateKeyPair('ES256');
    const rsJwk = {
      ...(await exportJWK(rsKeys.publicKey)),
      kid: 'rs-1',
      alg: 'RS256',
    };
    const esJwk = {
      ...(await exportJWK(esKeys.publicKey)),
      kid: 'es-1',
      alg: 'ES256',
    };
    const jwks = createLocalJWKSet({ keys: [rsJwk, esJwk] });

    const verifier = new OidcTokenVerifier(
      stubAuthConfig(),
      new DefaultOidcClaimMapper(),
      jwks,
    );

    const rsJwt = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'rs-1' })
      .setIssuer('https://auth.example.org/realms/dtaas')
      .setAudience('execution-manager')
      .setSubject('alice-uuid')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(rsKeys.privateKey);

    const esJwt = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: 'es-1' })
      .setIssuer('https://auth.example.org/realms/dtaas')
      .setAudience('execution-manager')
      .setSubject('org.user/123|ext')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(esKeys.privateKey);

    await expect(verifier.verifyBearerToken(rsJwt)).resolves.toEqual({
      sub: 'alice-uuid',
    });
    await expect(verifier.verifyBearerToken(esJwt)).resolves.toEqual({
      sub: 'org.user/123|ext',
    });
  });

  it('rejects alg=none, HS256 confusion, wrong issuer/audience, tampered signature, expired and missing sub', async () => {
    const rsKeys = await generateKeyPair('RS256');
    const otherKeys = await generateKeyPair('RS256');
    const rsJwk = {
      ...(await exportJWK(rsKeys.publicKey)),
      kid: 'rs-1',
      alg: 'RS256',
    };
    const jwks = createLocalJWKSet({ keys: [rsJwk] });

    const verifier = new OidcTokenVerifier(
      stubAuthConfig({ clockSkewSec: 5 }),
      new DefaultOidcClaimMapper(),
      jwks,
    );

    const unsignedHeader = Buffer.from(
      JSON.stringify({ alg: 'none', typ: 'JWT' }),
    ).toString('base64url');
    const unsignedPayload = Buffer.from(
      JSON.stringify({
        iss: 'https://auth.example.org/realms/dtaas',
        aud: 'execution-manager',
        sub: 'alice',
        exp: Math.floor(Date.now() / 1000) + 300,
      }),
    ).toString('base64url');
    await expect(
      verifier.verifyBearerToken(`${unsignedHeader}.${unsignedPayload}.`),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const hsToken = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('https://auth.example.org/realms/dtaas')
      .setAudience('execution-manager')
      .setSubject('alice')
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('symmetric-secret-key-at-least-32-bytes'));
    await expect(verifier.verifyBearerToken(hsToken)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    const wrongIssuer = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'rs-1' })
      .setIssuer('https://evil.example.org')
      .setAudience('execution-manager')
      .setSubject('alice')
      .setExpirationTime('5m')
      .sign(rsKeys.privateKey);
    await expect(
      verifier.verifyBearerToken(wrongIssuer),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const wrongAud = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'rs-1' })
      .setIssuer('https://auth.example.org/realms/dtaas')
      .setAudience('rabbitmq')
      .setSubject('alice')
      .setExpirationTime('5m')
      .sign(rsKeys.privateKey);
    await expect(verifier.verifyBearerToken(wrongAud)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    const tampered = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'rs-1' })
      .setIssuer('https://auth.example.org/realms/dtaas')
      .setAudience('execution-manager')
      .setSubject('alice')
      .setExpirationTime('5m')
      .sign(otherKeys.privateKey);
    await expect(verifier.verifyBearerToken(tampered)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    const nowSec = Math.floor(Date.now() / 1000);
    const expiredBeyondSkew = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'rs-1' })
      .setIssuer('https://auth.example.org/realms/dtaas')
      .setAudience('execution-manager')
      .setSubject('alice')
      .setExpirationTime(nowSec - 20)
      .sign(rsKeys.privateKey);
    await expect(
      verifier.verifyBearerToken(expiredBeyondSkew),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const withinSkew = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'rs-1' })
      .setIssuer('https://auth.example.org/realms/dtaas')
      .setAudience('execution-manager')
      .setSubject('alice')
      .setExpirationTime(nowSec - 2)
      .sign(rsKeys.privateKey);
    await expect(verifier.verifyBearerToken(withinSkew)).resolves.toEqual({
      sub: 'alice',
    });

    const futureNbf = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'rs-1' })
      .setIssuer('https://auth.example.org/realms/dtaas')
      .setAudience('execution-manager')
      .setSubject('alice')
      .setNotBefore(nowSec + 60)
      .setExpirationTime(nowSec + 300)
      .sign(rsKeys.privateKey);
    await expect(verifier.verifyBearerToken(futureNbf)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    const missingSub = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'rs-1' })
      .setIssuer('https://auth.example.org/realms/dtaas')
      .setAudience('execution-manager')
      .setExpirationTime('5m')
      .sign(rsKeys.privateKey);
    await expect(verifier.verifyBearerToken(missingSub)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    const missingExp = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'rs-1' })
      .setIssuer('https://auth.example.org/realms/dtaas')
      .setAudience('execution-manager')
      .setSubject('alice')
      .sign(rsKeys.privateKey);
    await expect(verifier.verifyBearerToken(missingExp)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('discovers JWKS from .well-known/openid-configuration over HTTP', async () => {
    const keys = await generateKeyPair('RS256');
    const jwk = {
      ...(await exportJWK(keys.publicKey)),
      kid: 'disc-1',
      alg: 'RS256',
    };
    const jwksBody: JSONWebKeySet = { keys: [jwk] };

    let baseUrl = '';
    const srv = createServer((req, res) => {
      if (req.url === '/.well-known/openid-configuration') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({ issuer: baseUrl, jwks_uri: `${baseUrl}/jwks` }),
        );
        return;
      }
      if (req.url === '/jwks') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(jwksBody));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    servers.push(srv);
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected port');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const verifier = new OidcTokenVerifier(
      stubAuthConfig({ issuerUrl: baseUrl }),
      new DefaultOidcClaimMapper(),
    );

    const jwt = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'disc-1' })
      .setIssuer(baseUrl)
      .setAudience('execution-manager')
      .setSubject('bob-id')
      .setExpirationTime('5m')
      .sign(keys.privateKey);

    await expect(verifier.verifyBearerToken(jwt)).resolves.toEqual({
      sub: 'bob-id',
    });
  });

  it('rejects OIDC discovery document whose issuer does not match configured issuerUrl', async () => {
    const srv = createServer((req, res) => {
      if (req.url === '/.well-known/openid-configuration') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            issuer: 'https://wrong-issuer.example.org',
            jwks_uri: 'https://wrong-issuer.example.org/jwks',
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    servers.push(srv);
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const verifier = new OidcTokenVerifier(
      stubAuthConfig({ issuerUrl: baseUrl }),
      new DefaultOidcClaimMapper(),
    );
    await expect(verifier.verifyBearerToken('a.b.c')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('maps OIDC discovery and JWKS outages to IdentityProviderUnavailableError and keeps an unknown signing key as 401', async () => {
    const keys = await generateKeyPair('RS256');
    const jwk = {
      ...(await exportJWK(keys.publicKey)),
      kid: 'k-1',
      alg: 'RS256',
    };
    let discoveryStatus = 503;
    let jwksStatus = 503;
    let baseUrl = '';
    const srv = createServer((req, res) => {
      const isJwks = req.url === '/jwks';
      res.statusCode = isJwks ? jwksStatus : discoveryStatus;
      if (res.statusCode !== 200) {
        res.end();
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify(
          isJwks
            ? { keys: [jwk] }
            : { issuer: baseUrl, jwks_uri: `${baseUrl}/jwks` },
        ),
      );
    });
    const closed = createServer();
    for (const server of [srv, closed]) {
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
    }
    servers.push(srv);
    baseUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const closedUrl = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
    await new Promise<void>((resolve) => closed.close(() => resolve()));

    const sign = (kid: string) =>
      new SignJWT({})
        .setProtectedHeader({ alg: 'RS256', kid })
        .setIssuer(baseUrl)
        .setAudience('execution-manager')
        .setSubject('bob-id')
        .setExpirationTime('5m')
        .sign(keys.privateKey);
    const jwt = await sign('k-1');
    const verifierFor = (overrides: Partial<AuthSettings>) =>
      new OidcTokenVerifier(
        stubAuthConfig(overrides),
        new DefaultOidcClaimMapper(),
      );

    const verifier = verifierFor({ issuerUrl: baseUrl });
    await expect(verifier.verifyBearerToken(jwt)).rejects.toBeInstanceOf(
      IdentityProviderUnavailableError,
    );
    discoveryStatus = 200;
    await expect(verifier.verifyBearerToken(jwt)).rejects.toBeInstanceOf(
      IdentityProviderUnavailableError,
    );
    jwksStatus = 200;
    await expect(
      verifier.verifyBearerToken(await sign('unknown-kid')),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(verifier.verifyBearerToken(jwt)).resolves.toEqual({
      sub: 'bob-id',
    });

    await expect(
      verifierFor({ issuerUrl: closedUrl }).verifyBearerToken(jwt),
    ).rejects.toBeInstanceOf(IdentityProviderUnavailableError);
    await expect(
      verifierFor({
        issuerUrl: baseUrl,
        jwksUri: `${closedUrl}/jwks`,
      }).verifyBearerToken(jwt),
    ).rejects.toBeInstanceOf(IdentityProviderUnavailableError);
  });

  it('refuses dev mode when NODE_ENV=production and resolves dev:<sub > in dev', async () => {
    const verifier = new OidcTokenVerifier(
      stubAuthConfig({ mode: 'dev', devSub: 'alice-dev' }),
      new DefaultOidcClaimMapper(),
    );

    verifier.onModuleInit();
    await expect(verifier.verifyBearerToken('ignored')).resolves.toEqual({
      sub: 'alice-dev',
    });
    await expect(verifier.verifyBearerToken('dev:bob-dev')).resolves.toEqual({
      sub: 'bob-dev',
    });

    process.env.NODE_ENV = 'production';
    expect(() => verifier.onModuleInit()).toThrow(
      'forbidden when NODE_ENV=production',
    );
  });
});

import {
  Inject,
  Injectable,
  Logger,
  type OnModuleInit,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import type { AuthSettings } from '../config/config.types.js';
import { CLAIM_MAPPER, OIDC_KEY_SET } from './auth.tokens.js';
import type { CallerIdentity } from './auth.types.js';
import type { IClaimMapper } from './interfaces/claim-mapper.interface.js';
import type { ITokenVerifier } from './interfaces/token-verifier.interface.js';

const ALLOWED_JWT_ALGORITHMS = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'ES256',
  'ES384',
  'EdDSA',
];

interface OidcDiscoveryDoc {
  issuer?: unknown;
  jwks_uri?: unknown;
}

const DISCOVERY_TIMEOUT_MS = 5000;

async function discoverJwksUri(issuerUrl: string): Promise<string> {
  const base = issuerUrl.replace(/\/+$/, '');
  const response = await fetch(`${base}/.well-known/openid-configuration`, {
    signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`OIDC discovery failed with status ${response.status}`);
  }
  const doc = (await response.json()) as OidcDiscoveryDoc;
  if (
    typeof doc.issuer !== 'string' ||
    doc.issuer.replace(/\/+$/, '') !== base
  ) {
    throw new Error('OIDC discovery document issuer mismatch');
  }
  if (typeof doc.jwks_uri !== 'string' || doc.jwks_uri.trim() === '') {
    throw new Error('OIDC discovery document missing jwks_uri');
  }
  return doc.jwks_uri;
}

@Injectable()
export default class OidcTokenVerifier implements ITokenVerifier, OnModuleInit {
  private readonly logger = new Logger(OidcTokenVerifier.name);
  private cachedKeySet?: { cacheKey: string; keySet: JWTVerifyGetKey };

  constructor(
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
    @Inject(CLAIM_MAPPER) private readonly claimMapper: IClaimMapper,
    @Optional()
    @Inject(OIDC_KEY_SET)
    private readonly injectedKeySet?: JWTVerifyGetKey,
  ) {}

  onModuleInit(): void {
    const auth = this.config.getAuth();
    if (auth.mode === 'dev') {
      if (process.env.NODE_ENV === 'production') {
        throw new Error(
          'auth.mode="dev" is forbidden when NODE_ENV=production',
        );
      }
      this.logger.warn(
        'Authentication running in DEV mode — OIDC JWT signature verification is disabled!',
      );
    }
  }

  async verifyBearerToken(rawJwt: string): Promise<CallerIdentity> {
    const settings = this.config.getAuth();
    if (settings.mode === 'dev') {
      return this.verifyDevToken(rawJwt, settings);
    }
    if (!settings.issuerUrl || !settings.audience) {
      throw new UnauthorizedException('OIDC authentication is not configured');
    }

    try {
      const keySet = await this.resolveKeySet(settings);
      const { payload } = await jwtVerify(rawJwt, keySet, {
        algorithms: ALLOWED_JWT_ALGORITHMS,
        issuer: settings.issuerUrl,
        audience: settings.audience,
        clockTolerance: settings.clockSkewSec,
        requiredClaims: ['exp'],
      });
      return this.claimMapper.mapClaims(payload);
    } catch (error: unknown) {
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException('Invalid or expired bearer token');
    }
  }

  private verifyDevToken(
    rawJwt: string,
    settings: AuthSettings,
  ): CallerIdentity {
    if (process.env.NODE_ENV === 'production') {
      throw new UnauthorizedException(
        'Dev auth mode is forbidden in production',
      );
    }
    if (rawJwt.startsWith('dev:')) {
      const customSub = rawJwt.slice(4).trim();
      if (!customSub) {
        throw new UnauthorizedException('Dev token subject must not be empty');
      }
      return { sub: customSub };
    }
    return { sub: settings.devSub };
  }

  private async resolveKeySet(
    settings: AuthSettings,
  ): Promise<JWTVerifyGetKey> {
    if (this.injectedKeySet !== undefined) return this.injectedKeySet;
    const cacheKey = `${settings.issuerUrl}|${settings.jwksUri ?? ''}|${settings.jwksCooldownSec}`;
    if (this.cachedKeySet?.cacheKey === cacheKey) {
      return this.cachedKeySet.keySet;
    }
    const jwksUri =
      settings.jwksUri ?? (await discoverJwksUri(settings.issuerUrl!));
    const keySet = createRemoteJWKSet(new URL(jwksUri), {
      cooldownDuration: settings.jwksCooldownSec * 1000,
    });
    this.cachedKeySet = { cacheKey, keySet };
    return keySet;
  }
}

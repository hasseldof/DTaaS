import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import AccessPolicy from './access.policy.js';
import AuthGuard from './auth.guard.js';
import {
  AUTHORIZATION_POLICY,
  CLAIM_MAPPER,
  OIDC_KEY_SET,
  TOKEN_VERIFIER,
} from './auth.tokens.js';
import DefaultOidcClaimMapper from './default-oidc-claim.mapper.js';
import HttpAuthzMapper from './http-authz.mapper.js';
import OidcTokenVerifier from './oidc-token.verifier.js';

@Module({
  providers: [
    { provide: OIDC_KEY_SET, useValue: undefined },
    DefaultOidcClaimMapper,
    { provide: CLAIM_MAPPER, useExisting: DefaultOidcClaimMapper },
    OidcTokenVerifier,
    { provide: TOKEN_VERIFIER, useExisting: OidcTokenVerifier },
    AccessPolicy,
    { provide: AUTHORIZATION_POLICY, useExisting: AccessPolicy },
    HttpAuthzMapper,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [
    TOKEN_VERIFIER,
    CLAIM_MAPPER,
    AUTHORIZATION_POLICY,
    OidcTokenVerifier,
    AccessPolicy,
    HttpAuthzMapper,
  ],
})
export default class DtaasAuthModule {}

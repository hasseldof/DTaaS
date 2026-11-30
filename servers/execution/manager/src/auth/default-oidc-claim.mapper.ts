import { Injectable, UnauthorizedException } from '@nestjs/common';
import type { JWTPayload } from 'jose';
import type { CallerIdentity } from './auth.types.js';
import type { IClaimMapper } from './interfaces/claim-mapper.interface.js';

@Injectable()
export default class DefaultOidcClaimMapper implements IClaimMapper {
  mapClaims(payload: JWTPayload): CallerIdentity {
    if (typeof payload.sub !== 'string' || payload.sub.trim() === '') {
      throw new UnauthorizedException('Bearer token missing "sub" claim');
    }
    return { sub: payload.sub.trim() };
  }
}

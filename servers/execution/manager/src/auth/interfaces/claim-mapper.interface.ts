import type { JWTPayload } from 'jose';
import type { CallerIdentity } from '../auth.types.js';

export interface IClaimMapper {
  mapClaims(payload: JWTPayload): CallerIdentity;
}

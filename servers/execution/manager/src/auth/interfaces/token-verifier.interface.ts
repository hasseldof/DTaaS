import type { CallerIdentity } from '../auth.types.js';

export interface ITokenVerifier {
  verifyBearerToken(rawJwt: string): Promise<CallerIdentity>;
}

import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator.js';
import { TOKEN_VERIFIER } from './auth.tokens.js';
import type { CallerIdentity } from './auth.types.js';
import type { ITokenVerifier } from './interfaces/token-verifier.interface.js';

interface HttpRequestLike {
  headers: Record<string, string | string[] | undefined>;
  caller?: CallerIdentity;
}

function extractBearerToken(
  authorizationHeader: string | string[] | undefined,
): string {
  if (typeof authorizationHeader !== 'string') {
    throw new UnauthorizedException('Missing Bearer authorization header');
  }
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  const token = match?.[1]?.trim();
  if (!token) {
    throw new UnauthorizedException('Invalid Bearer authorization header');
  }
  return token;
}

@Injectable()
export default class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(TOKEN_VERIFIER) private readonly tokenVerifier: ITokenVerifier,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<HttpRequestLike>();
    const rawJwt = extractBearerToken(request.headers.authorization);
    request.caller = await this.tokenVerifier.verifyBearerToken(rawJwt);
    return true;
  }
}

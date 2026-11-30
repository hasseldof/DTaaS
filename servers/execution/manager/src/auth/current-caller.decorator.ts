import {
  createParamDecorator,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import type { CallerIdentity } from './auth.types.js';

interface RequestWithCaller {
  caller?: CallerIdentity;
}

export const CurrentCaller = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): CallerIdentity => {
    const request = ctx.switchToHttp().getRequest<RequestWithCaller>();
    if (request.caller === undefined) {
      throw new UnauthorizedException('Caller identity missing');
    }
    return request.caller;
  },
);

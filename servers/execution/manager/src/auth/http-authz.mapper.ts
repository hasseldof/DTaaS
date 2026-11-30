import { Injectable } from '@nestjs/common';
import { AppError } from '../common/errors/app.error.js';
import type { AuthzDecision } from './auth.types.js';

@Injectable()
export default class HttpAuthzMapper {
  assertAllowed(decision: AuthzDecision, resourceLabel: string): void {
    if (decision.allowed) return;
    if (decision.reason === 'forbidden') {
      throw new AppError(
        'forbidden',
        `Operation on ${resourceLabel} is forbidden`,
      );
    }
    throw new AppError('not_found', `${resourceLabel} was not found`);
  }
}

import { TransientInfrastructureError } from '../common/errors/domain.error.js';

export class IdentityProviderUnavailableError extends TransientInfrastructureError {
  constructor(reason: string) {
    super(`Identity provider is unavailable: ${reason}`);
  }
}

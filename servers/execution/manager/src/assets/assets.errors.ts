import { TransientInfrastructureError } from '../common/errors/domain.error.js';

export class AssetSourceUnavailableError extends TransientInfrastructureError {
  constructor(message: string) {
    super(message);
  }
}

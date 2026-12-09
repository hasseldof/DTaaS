import { TransientInfrastructureError } from '../common/errors/domain.error.js';

export class DatabaseNotConfiguredError extends TransientInfrastructureError {
  constructor(label: string) {
    super(`${label} database pool is not configured`);
  }
}

export class DatabaseLockTimeoutError extends TransientInfrastructureError {
  constructor(message = 'Execution lock timed out; please retry shortly') {
    super(message);
  }
}

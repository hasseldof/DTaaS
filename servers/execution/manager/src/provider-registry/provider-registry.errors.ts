import {
  EntityConflictError,
  EntityNotFoundError,
} from '../common/errors/domain.error.js';

export class ComputeProviderAlreadyExistsError extends EntityConflictError {
  constructor(name: string) {
    super(`Compute provider "${name}" already exists in this scope`);
  }
}

export class ComputeProviderNotFoundError extends EntityNotFoundError {
  constructor(message = 'Compute provider was not found') {
    super(message);
  }
}

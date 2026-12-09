import {
  EntityNotFoundError,
  TransientInfrastructureError,
} from '../common/errors/domain.error.js';

export class ExecutionNotFoundError extends EntityNotFoundError {
  constructor(message = 'Execution was not found') {
    super(message);
  }
}

export class UnsupportedActionKindError extends Error {
  constructor(kind: string) {
    super(`Unsupported action kind "${kind}"`);
    this.name = 'UnsupportedActionKindError';
  }
}

export class IllegalExecutionTransitionError extends Error {
  readonly from: string;
  readonly to: string;

  constructor(from: string, to: string) {
    super(`Illegal execution status transition from "${from}" to "${to}"`);
    this.name = 'IllegalExecutionTransitionError';
    this.from = from;
    this.to = to;
  }
}

export class ExecutionQueueNotConfiguredError extends TransientInfrastructureError {
  constructor(message = 'Execution job queue database URL is not configured') {
    super(message);
  }
}

export class ExecutionActionEnqueueConflictError extends TransientInfrastructureError {
  readonly executionId: string;
  readonly actionId: string;

  constructor(executionId: string, actionId: string) {
    super(
      `Failed to enqueue action "${actionId}" for execution "${executionId}" due to an active queue singleton conflict`,
    );
    this.executionId = executionId;
    this.actionId = actionId;
  }
}

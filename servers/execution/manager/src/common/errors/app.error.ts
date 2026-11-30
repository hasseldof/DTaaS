export type AppErrorCode =
  | 'bad_request'
  | 'validation_failed'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'payload_too_large'
  | 'unprocessable_entity'
  | 'not_implemented'
  | 'service_unavailable'
  | 'internal_error';

export interface ValidationIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

interface ErrorDescriptor {
  readonly status: number;
  readonly title: string;
}

const ERROR_DESCRIPTORS: Record<AppErrorCode, ErrorDescriptor> = {
  bad_request: { status: 400, title: 'Bad Request' },
  validation_failed: { status: 400, title: 'Validation Failed' },
  unauthorized: { status: 401, title: 'Unauthorized' },
  forbidden: { status: 403, title: 'Forbidden' },
  not_found: { status: 404, title: 'Not Found' },
  conflict: { status: 409, title: 'Conflict' },
  payload_too_large: { status: 413, title: 'Payload Too Large' },
  unprocessable_entity: { status: 422, title: 'Unprocessable Entity' },
  not_implemented: { status: 501, title: 'Not Implemented' },
  service_unavailable: { status: 503, title: 'Service Unavailable' },
  internal_error: { status: 500, title: 'Internal Server Error' },
};

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly status: number;
  readonly title: string;
  readonly detail: string;
  readonly issues?: readonly ValidationIssue[];

  constructor(
    code: AppErrorCode,
    detail: string,
    issues?: readonly ValidationIssue[],
  ) {
    super(detail);
    this.name = 'AppError';
    const descriptor = ERROR_DESCRIPTORS[code];
    this.code = code;
    this.status = descriptor.status;
    this.title = descriptor.title;
    this.detail = detail;
    this.issues = issues;
  }
}

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  return 'Unexpected error';
}

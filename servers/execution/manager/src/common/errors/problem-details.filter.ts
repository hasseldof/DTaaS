import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { AppError, type ValidationIssue } from './app.error.js';
import {
  DomainValidationError,
  EntityConflictError,
  EntityForbiddenError,
  EntityNotFoundError,
  TransientInfrastructureError,
} from './domain.error.js';

export interface ProblemDetailsBody {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail: string;
  readonly issues?: readonly ValidationIssue[];
}

interface HttpResponseLike {
  status(code: number): HttpResponseLike;
  setHeader(name: string, value: string): void;
  json(body: ProblemDetailsBody): void;
}

interface ConfigErrorLike {
  readonly name: string;
  readonly message: string;
  readonly issues: readonly ValidationIssue[];
}

const STATUS_CODES_MAP: Record<number, { code: string; title: string }> = {
  400: { code: 'bad_request', title: 'Bad Request' },
  401: { code: 'unauthorized', title: 'Unauthorized' },
  403: { code: 'forbidden', title: 'Forbidden' },
  404: { code: 'not_found', title: 'Not Found' },
  409: { code: 'conflict', title: 'Conflict' },
  413: { code: 'payload_too_large', title: 'Payload Too Large' },
  422: { code: 'unprocessable_entity', title: 'Unprocessable Entity' },
  501: { code: 'not_implemented', title: 'Not Implemented' },
  503: { code: 'service_unavailable', title: 'Service Unavailable' },
};

function isConfigValidationError(error: unknown): error is ConfigErrorLike {
  if (!(error instanceof Error)) return false;
  if (error.name !== 'ConfigurationValidationError') return false;
  const candidate = error as Partial<ConfigErrorLike>;
  return Array.isArray(candidate.issues);
}

function readHttpExceptionDetail(exception: HttpException): string {
  const response = exception.getResponse();
  if (typeof response === 'string') return response;
  if (typeof response === 'object' && response !== null) {
    const record = response as Record<string, unknown>;
    if (typeof record.message === 'string') return record.message;
    if (Array.isArray(record.message)) {
      return record.message
        .filter((item): item is string => typeof item === 'string')
        .join('; ');
    }
  }
  return exception.message;
}

function buildHttpExceptionProblem(
  exception: HttpException,
): ProblemDetailsBody {
  const status = exception.getStatus();
  const mapped = STATUS_CODES_MAP[status] ?? {
    code: status >= 500 ? 'internal_error' : 'bad_request',
    title: 'Request Error',
  };
  return {
    type: `urn:dtaas:error:${mapped.code}`,
    title: mapped.title,
    status,
    detail: readHttpExceptionDetail(exception),
  };
}

@Catch()
export default class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<HttpResponseLike>();
    const body = this.toProblemDetails(exception);

    if (body.status === HttpStatus.UNAUTHORIZED) {
      response.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
    }
    response.setHeader('Content-Type', 'application/problem+json');
    response.status(body.status).json(body);
  }

  private toProblemDetails(exception: unknown): ProblemDetailsBody {
    if (exception instanceof AppError) {
      return {
        type: `urn:dtaas:error:${exception.code}`,
        title: exception.title,
        status: exception.status,
        detail: exception.detail,
        ...(exception.issues?.length ? { issues: exception.issues } : {}),
      };
    }
    if (isConfigValidationError(exception)) {
      return {
        type: 'urn:dtaas:error:validation_failed',
        title: 'Validation Failed',
        status: HttpStatus.BAD_REQUEST,
        detail: exception.message,
        ...(exception.issues.length ? { issues: exception.issues } : {}),
      };
    }
    if (exception instanceof EntityNotFoundError) {
      return {
        type: 'urn:dtaas:error:not_found',
        title: 'Not Found',
        status: HttpStatus.NOT_FOUND,
        detail: exception.message,
      };
    }
    if (exception instanceof EntityForbiddenError) {
      return {
        type: 'urn:dtaas:error:forbidden',
        title: 'Forbidden',
        status: HttpStatus.FORBIDDEN,
        detail: exception.message,
      };
    }
    if (exception instanceof EntityConflictError) {
      return {
        type: 'urn:dtaas:error:conflict',
        title: 'Conflict',
        status: HttpStatus.CONFLICT,
        detail: exception.message,
      };
    }
    if (exception instanceof DomainValidationError) {
      return {
        type: 'urn:dtaas:error:bad_request',
        title: 'Bad Request',
        status: HttpStatus.BAD_REQUEST,
        detail: exception.message,
      };
    }
    if (exception instanceof TransientInfrastructureError) {
      return {
        type: 'urn:dtaas:error:service_unavailable',
        title: 'Service Unavailable',
        status: HttpStatus.SERVICE_UNAVAILABLE,
        detail: exception.message,
      };
    }
    if (exception instanceof HttpException) {
      return buildHttpExceptionProblem(exception);
    }
    this.logger.error(
      exception instanceof Error
        ? (exception.stack ?? exception.message)
        : String(exception),
    );
    return {
      type: 'urn:dtaas:error:internal_error',
      title: 'Internal Server Error',
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      detail: 'An unexpected internal error occurred',
    };
  }
}

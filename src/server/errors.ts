export interface FieldError {
  field: string;
  message: string;
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: FieldError[];
  public readonly isOperational: boolean;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    options?: { details?: FieldError[]; cause?: unknown; isOperational?: boolean },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = options?.details;
    this.isOperational = options?.isOperational ?? true;
    Error.captureStackTrace?.(this, this.constructor);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: FieldError[]) {
    super(400, 'VALIDATION_ERROR', message, { details });
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(401, 'UNAUTHORIZED', message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Access denied') {
    super(403, 'FORBIDDEN', message);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(404, 'NOT_FOUND', message);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource already exists') {
    super(409, 'CONFLICT', message);
  }
}

export class TooManyRequestsError extends AppError {
  constructor(message = 'Too many requests. Please try again later.') {
    super(429, 'RATE_LIMITED', message);
  }
}

export class DatabaseError extends AppError {
  constructor(message = 'Database operation failed. Please try again later.', cause?: unknown) {
    super(500, 'DATABASE_ERROR', message, { cause, isOperational: false });
  }
}

interface PostgresErrorLike {
  code?: string;
  constraint?: string;
  cause?: PostgresErrorLike;
}

export function extractPgErrorCode(err: unknown): { code?: string; constraint?: string } {
  if (!err || typeof err !== 'object') {
    return {};
  }
  const pgErr = err as PostgresErrorLike;
  if (typeof pgErr.code === 'string') {
    return { code: pgErr.code, constraint: pgErr.constraint };
  }
  if (pgErr.cause && typeof pgErr.cause.code === 'string') {
    return { code: pgErr.cause.code, constraint: pgErr.cause.constraint };
  }
  return {};
}

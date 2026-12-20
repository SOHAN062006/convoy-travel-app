import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppError, NotFoundError, extractPgErrorCode } from '../errors.ts';
import type { Logger } from '../logger.ts';
import type { RequestWithId } from './requestLogger.ts';

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new NotFoundError(`Route not found: ${req.method} ${req.path}`));
}

export function createErrorHandler(log: Logger) {
  return (
    err: unknown,
    req: RequestWithId,
    res: Response,
    _next: NextFunction,
  ): void => {
    const requestId = req.requestId;

    // Already started streaming response; delegate to Express default handler.
    if (res.headersSent) {
      log.error('error_after_headers_sent', { requestId, error: err });
      return;
    }

    // Malformed JSON payload from express.json()
    if (
      err instanceof SyntaxError &&
      'status' in err &&
      (err as { status?: number }).status === 400 &&
      'body' in err
    ) {
      res.status(400).json({
        error: {
          code: 'INVALID_JSON',
          message: 'Request body contains malformed JSON.',
          requestId,
        },
      });
      return;
    }

    // Request body exceeded express.json() limit
    if (
      err &&
      typeof err === 'object' &&
      'type' in err &&
      (err as { type?: string }).type === 'entity.too.large'
    ) {
      res.status(413).json({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request payload is too large.',
          requestId,
        },
      });
      return;
    }

    // Uncaught Zod validation error
    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request input.',
          details: err.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
          requestId,
        },
      });
      return;
    }

    // Typed application errors
    if (err instanceof AppError) {
      if (err.statusCode >= 500) {
        log.error('app_error', {
          requestId,
          code: err.code,
          statusCode: err.statusCode,
          error: err.cause ?? err,
        });
      }
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
          requestId,
        },
      });
      return;
    }

    // Unmapped PostgreSQL errors (never expose table names, constraints, or SQL)
    const { code: pgCode } = extractPgErrorCode(err);
    if (pgCode === '22P02') {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid input syntax.',
          requestId,
        },
      });
      return;
    }
    if (pgCode === '23505') {
      res.status(409).json({
        error: {
          code: 'CONFLICT',
          message: 'Resource already exists.',
          requestId,
        },
      });
      return;
    }

    // Unexpected errors: log full details internally, return sanitized 500
    log.error('unhandled_error', {
      requestId,
      method: req.method,
      path: req.originalUrl.split('?')[0],
      error: err,
    });

    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred. Please try again later.',
        requestId,
      },
    });
  };
}

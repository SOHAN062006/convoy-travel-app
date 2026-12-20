import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Wraps async Express 4 route handlers so rejected promises always flow
 * into the centralized error-handling middleware instead of hanging or crashing.
 */
export function asyncHandler<TReq extends Request = Request>(
  fn: (req: TReq, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as TReq, res, next)).catch(next);
  };
}

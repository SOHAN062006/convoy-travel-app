import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';
import { ValidationError } from '../errors.ts';

type Target = 'body' | 'params' | 'query';

export function validate<T extends z.ZodTypeAny>(schema: T, target: Target = 'body') {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req[target]);
    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        field: issue.path.join('.') || target,
        message: issue.message,
      }));
      next(new ValidationError('Invalid request input.', details));
      return;
    }

    req[target] = result.data;
    next();
  };
}

import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Logger } from '../logger.ts';

export interface RequestWithId extends Request {
  requestId?: string;
}

export function createRequestLogger(log: Logger) {
  return (req: RequestWithId, res: Response, next: NextFunction): void => {
    const incomingId = req.headers['x-request-id'];
    const requestId =
      typeof incomingId === 'string' && /^[a-zA-Z0-9._-]{1,64}$/.test(incomingId)
        ? incomingId
        : crypto.randomUUID();

    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const startNs = process.hrtime.bigint();

    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      const meta = {
        requestId,
        method: req.method,
        path: req.originalUrl.split('?')[0],
        statusCode: res.statusCode,
        durationMs: Math.round(durationMs * 100) / 100,
        ip: req.ip,
      };
      if (res.statusCode >= 500) {
        log.error('http_request', meta);
      } else if (res.statusCode >= 400) {
        log.warn('http_request', meta);
      } else {
        log.info('http_request', meta);
      }
    });

    next();
  };
}

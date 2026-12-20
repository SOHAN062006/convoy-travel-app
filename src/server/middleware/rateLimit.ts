import { rateLimit } from 'express-rate-limit';
import type { AppConfig } from '../config.ts';

/**
 * Rate limiter protecting auth endpoints (signup & login) against brute-force
 * and credential-stuffing abuse.
 *
 * Multi-instance note:
 * For horizontal scaling across multiple containers, pass a shared Redis store
 * (e.g. `rate-limit-redis`) via `store` without changing route code.
 */
export function createAuthRateLimiter(config: AppConfig) {
  return rateLimit({
    windowMs: config.authRateLimitWindowMs,
    max: config.authRateLimitMax,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many authentication attempts. Please try again later.',
      },
    },
  });
}

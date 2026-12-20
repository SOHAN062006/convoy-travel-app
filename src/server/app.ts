import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { DeadZoneRepository } from '../db/queries/deadzone.ts';
import type { TripRepository } from '../db/queries/trips.ts';
import type { UserRepository } from '../db/queries/users.ts';
import type { AppConfig } from './config.ts';
import { extractAuthCookie } from './cookies.ts';
import { ForbiddenError } from './errors.ts';
import type { Logger } from './logger.ts';
import {
  createRequireAuth,
  type FirebaseTokenVerifier,
} from './middleware/auth.ts';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.ts';
import { createAuthRateLimiter } from './middleware/rateLimit.ts';
import { createRequestLogger } from './middleware/requestLogger.ts';
import { noopRealtimePublisher, type RealtimePublisher } from './realtime/index.ts';
import { createAuthRouter } from './routes/auth.ts';
import { createDeadZoneRouter } from './routes/deadzone.ts';
import { createHealthRouter } from './routes/health.ts';
import { createTripsRouter } from './routes/trips.ts';
import { createVoiceRouter } from './routes/voice.ts';
import { createAuthService } from './services/authService.ts';
import { createTripService } from './services/tripService.ts';

export interface AppDependencies {
  config: AppConfig;
  logger: Logger;
  userRepo: UserRepository;
  tripRepo: TripRepository;
  deadZoneRepo?: DeadZoneRepository;
  realtimePublisher?: RealtimePublisher;
  verifyFirebaseToken?: FirebaseTokenVerifier;
  /**
   * When true, mounts a JSON 404 catch-all for all unmatched routes (used in tests
   * and API-only mode). When false (full-stack Vite/static mode), only unmatched
   * `/api/*` paths return JSON 404 so static SPA routes still resolve.
   */
  apiOnly?: boolean;
}

export function createApp(deps: AppDependencies): Express {
  const app = express();
  const publisher = deps.realtimePublisher ?? noopRealtimePublisher;

  // Accurate client IP behind Cloud Run / reverse proxies (required for rate limiting).
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
    }),
  );

  // Explicit origin allowlist when configured; never wildcard with credentials.
  if (deps.config.allowedOrigins.length > 0) {
    app.use(
      cors({
        origin: (origin, callback) => {
          if (!origin || deps.config.allowedOrigins.includes(origin)) {
            callback(null, true);
            return;
          }
          callback(null, false);
        },
        credentials: true,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
      }),
    );
  }

  const authRateLimiter = createAuthRateLimiter(deps.config);

  app.use(createRequestLogger(deps.logger));
  // Rate-limit auth endpoints before JSON parsing so malformed payload floods are throttled too.
  app.use(['/api/auth/signup', '/api/auth/login'], authRateLimiter);
  app.use(express.json({ limit: '100kb' }));

  // CSRF guard for cookie-authenticated state-changing requests (important when SameSite=None is used for HTTPS preview iframes).
  app.use('/api', (req, _res, next) => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      next();
      return;
    }
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      next();
      return;
    }
    if (!extractAuthCookie(req.headers.cookie)) {
      next();
      return;
    }
    const originHeader = req.headers.origin;
    if (!originHeader || typeof originHeader !== 'string') {
      next();
      return;
    }
    if (deps.config.allowedOrigins.includes(originHeader)) {
      next();
      return;
    }
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      const host = (req.headers.host ?? '').toLowerCase();
      const forwardedHostRaw = req.headers['x-forwarded-host'];
      const forwardedHost =
        typeof forwardedHostRaw === 'string'
          ? forwardedHostRaw.split(',')[0].trim().toLowerCase()
          : '';
      if (originHost && (originHost === host || originHost === forwardedHost)) {
        next();
        return;
      }
    } catch {
      // Invalid Origin URL falls through to rejection.
    }
    next(new ForbiddenError('Cross-site request rejected.'));
  });

  const authService = createAuthService(deps.userRepo, deps.config);
  const tripService = createTripService(deps.tripRepo, deps.config, publisher);
  const requireAuth = createRequireAuth(authService, deps.userRepo, deps.verifyFirebaseToken);

  app.use('/api', createHealthRouter());
  app.use(
    '/api/auth',
    createAuthRouter({
      authService,
      requireAuth,
      secureCookies: deps.config.nodeEnv === 'production',
    }),
  );
  app.use(
    '/api/trips',
    createTripsRouter({
      tripService,
      requireAuth,
    }),
  );
  app.use(
    '/api/voice',
    createVoiceRouter({
      config: deps.config,
      requireAuth,
    }),
  );
  if (deps.deadZoneRepo) {
    app.use(
      '/api/deadzone',
      createDeadZoneRouter({
        config: deps.config,
        requireAuth,
        deadZoneRepo: deps.deadZoneRepo,
      }),
    );
  }

  // Always return JSON 404 for unknown API paths.
  app.use('/api', notFoundHandler);

  if (deps.apiOnly) {
    app.use(notFoundHandler);
    app.use(createErrorHandler(deps.logger));
  }

  return app;
}

export { createErrorHandler };

import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { closePool } from './src/db/index.ts';
import { pgDeadZoneRepository } from './src/db/queries/deadzone.ts';
import { pgTripRepository } from './src/db/queries/trips.ts';
import { pgUserRepository } from './src/db/queries/users.ts';
import { adminAuth } from './src/lib/firebase-admin.ts';
import { createApp, createErrorHandler } from './src/server/app.ts';
import { loadConfig } from './src/server/config.ts';
import { startValidationScheduler } from './src/server/deadzone/validationJob.ts';
import { logger } from './src/server/logger.ts';
import {
  attachRealtime,
  createDeferredRealtimePublisher,
} from './src/server/realtime/index.ts';
import { createAuthService } from './src/server/services/authService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer(): Promise<void> {
  const config = loadConfig();

  if (config.ephemeralJwtSecret) {
    logger.warn('jwt_secret_ephemeral_fallback', {
      message:
        'JWT_SECRET is not set; using an ephemeral in-memory secret. Set JWT_SECRET in production and multi-instance deployments so tokens stay valid across restarts and instances.',
    });
  }

  const verifyFirebaseToken = (token: string) => adminAuth.verifyIdToken(token);
  const authService = createAuthService(pgUserRepository, config);
  const realtimePublisher = createDeferredRealtimePublisher();

  const app = createApp({
    config,
    logger,
    userRepo: pgUserRepository,
    tripRepo: pgTripRepository,
    deadZoneRepo: pgDeadZoneRepository,
    realtimePublisher,
    verifyFirebaseToken,
    apiOnly: false,
  });

  // Mount Vite middleware in development or static dist assets in production.
  // Backend API routes are already registered above so /api/* never falls through to HTML.
  if (config.nodeEnv !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  // Final centralized error handler catches errors from API routes and downstream middleware.
  app.use(createErrorHandler(logger));

  // Attach Socket.IO directly onto the HTTP server so REST and WebSockets share port 3000.
  const httpServer = http.createServer(app);
  const realtime = attachRealtime(httpServer, {
    config,
    logger,
    authService,
    userRepo: pgUserRepository,
    tripRepo: pgTripRepository,
    deadZoneRepo: pgDeadZoneRepository,
    verifyFirebaseToken,
  });
  realtimePublisher.bind(realtime.publisher);

  const validationScheduler = startValidationScheduler(pgDeadZoneRepository, {
    intervalMs: config.deadZoneValidationIntervalMs,
    confirmationThreshold: config.confirmationThreshold,
    rollingWindowDays: config.deadZoneRollingWindowDays,
    demotionWindowDays: config.deadZoneDemotionWindowDays,
    logger,
  });

  let isShuttingDown = false;
  const shutdown = (signal: string): void => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;
    validationScheduler.stop();
    logger.info('server_shutdown_started', { signal });

    Promise.resolve()
      .then(() => realtime.close())
      .catch((wsErr) => {
        logger.error('ws_server_close_error', { error: wsErr });
      })
      .finally(async () => {
        if (httpServer.listening) {
          await new Promise<void>((resolve) => {
            httpServer.close((closeErr) => {
              if (closeErr) {
                logger.error('http_server_close_error', { error: closeErr });
              }
              resolve();
            });
          });
        }
        try {
          await closePool();
          logger.info('server_shutdown_complete', { signal });
          process.exit(0);
        } catch (poolErr) {
          logger.error('pg_pool_close_error', { error: poolErr });
          process.exit(1);
        }
      });

    // Force exit if connections refuse to drain within 10s.
    setTimeout(() => {
      logger.error('server_shutdown_forced', { signal });
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    logger.error('unhandled_promise_rejection', { error: reason });
  });

  process.on('uncaughtException', (error) => {
    logger.error('uncaught_exception', { error });
    shutdown('uncaughtException');
  });

  httpServer.listen(config.port, '0.0.0.0', () => {
    logger.info('server_started', {
      port: config.port,
      nodeEnv: config.nodeEnv,
    });
  });
}

startServer().catch((error) => {
  logger.error('server_startup_failed', { error });
  process.exit(1);
});

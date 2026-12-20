import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { DeadZoneRepository } from '../../db/queries/deadzone.ts';
import type { AppConfig } from '../config.ts';
import { importHeuristicBaselineForRoute } from '../deadzone/heuristicImporter.ts';
import { createOpenCellIdProvider, type CellTowerProvider } from '../deadzone/opencellid.ts';
import { runDeadZoneValidationJob } from '../deadzone/validationJob.ts';
import { AppError } from '../errors.ts';
import { validate } from '../middleware/validate.ts';
import { importBaselineBodySchema, type ImportBaselineInput } from '../validators.ts';
import { asyncHandler } from './asyncHandler.ts';

export interface DeadZoneRouterDeps {
  config: AppConfig;
  requireAuth: RequestHandler;
  deadZoneRepo: DeadZoneRepository;
  cellTowerProviderFactory?: (apiKey: string) => CellTowerProvider;
}

const segmentsQuerySchema = z.object({
  geohashes: z
    .string({ error: 'geohashes query parameter is required' })
    .trim()
    .min(1, 'geohashes query parameter is required')
    .transform((val) =>
      val
        .split(',')
        .map((g) => g.trim().toLowerCase())
        .filter(Boolean),
    )
    .pipe(
      z
        .array(z.string().regex(/^[0-9bcdefghjkmnpqrstuvwxyz]{4,8}$/, 'Invalid geohash format'))
        .min(1, 'Provide at least one geohash')
        .max(30, 'At most 30 geohashes are allowed per lookup'),
    ),
});

export function createDeadZoneRouter({
  config,
  requireAuth,
  deadZoneRepo,
  cellTowerProviderFactory = (apiKey) => createOpenCellIdProvider({ apiKey }),
}: DeadZoneRouterDeps): Router {
  const router = Router();

  const importLimiter = rateLimit({
    windowMs: 60_000,
    max: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many baseline import requests. Please wait a minute and try again.',
      },
    },
  });

  const validateLimiter = rateLimit({
    windowMs: 60_000,
    max: 5,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many validation requests. Please wait a minute and try again.',
      },
    },
  });

  // Server-side proxy for OpenCelliD baseline imports; OPENCELLID_API_KEY never leaves the server.
  router.post(
    '/import-baseline',
    requireAuth,
    importLimiter,
    validate(importBaselineBodySchema),
    asyncHandler(async (req, res) => {
      const apiKey = config.openCellIdApiKey.trim();
      if (!apiKey) {
        throw new AppError(
          503,
          'OPENCELLID_NOT_CONFIGURED',
          'OPENCELLID_API_KEY is not configured in the server environment.',
        );
      }

      const body = req.body as ImportBaselineInput;
      const provider = cellTowerProviderFactory(apiKey);

      try {
        const summary = await importHeuristicBaselineForRoute(
          body.waypoints,
          provider,
          deadZoneRepo,
          {
            precision: body.precision ?? config.segmentGeohashPrecision,
            searchRadiusMeters: body.searchRadiusMeters ?? 5000,
          },
        );
        res.status(200).json(summary);
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        const message = error instanceof Error ? error.message : 'OpenCelliD request failed.';
        throw new AppError(502, 'OPENCELLID_UPSTREAM_ERROR', message);
      }
    }),
  );

  // Stage 5: Trigger the validation/promotion/demotion job on demand (in addition to nightly schedule).
  router.post(
    '/validate',
    requireAuth,
    validateLimiter,
    asyncHandler(async (_req, res) => {
      const summary = await runDeadZoneValidationJob(deadZoneRepo, {
        confirmationThreshold: config.confirmationThreshold,
        rollingWindowDays: config.deadZoneRollingWindowDays,
        demotionWindowDays: config.deadZoneDemotionWindowDays,
      });
      res.status(200).json(summary);
    }),
  );

  // Stage 5: Lookup confirmed & estimated dead-zone status for up to 30 geohash cells.
  router.get(
    '/segments',
    requireAuth,
    validate(segmentsQuerySchema, 'query'),
    asyncHandler(async (req, res) => {
      const { geohashes } = req.query as unknown as { geohashes: string[] };
      const segments = await deadZoneRepo.lookupSegmentsForWarning(geohashes);
      res.status(200).json({ segments });
    }),
  );

  return router;
}

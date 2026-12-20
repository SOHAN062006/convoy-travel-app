import { Router, type RequestHandler } from 'express';
import type { AuthenticatedRequest } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import type { TripService } from '../services/tripService.ts';
import {
  createTripBodySchema,
  joinTripBodySchema,
  tripIdParamSchema,
} from '../validators.ts';
import { asyncHandler } from './asyncHandler.ts';

export interface TripsRouterDeps {
  tripService: TripService;
  requireAuth: RequestHandler;
}

export function createTripsRouter({ tripService, requireAuth }: TripsRouterDeps): Router {
  const router = Router();

  router.use(requireAuth);

  // Create a trip (creator becomes owner inside a DB transaction)
  router.post(
    '/',
    validate(createTripBodySchema, 'body'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const trip = await tripService.createTrip(req.auth!.userId, req.body);
      res.status(201).json({ trip });
    }),
  );

  // List all trips the authenticated user belongs to (no hardcoded limit)
  router.get(
    '/',
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const trips = await tripService.listMyTrips(req.auth!.userId);
      res.status(200).json({ trips });
    }),
  );

  // Join a trip via its short shareable code
  // Registered before /:tripId so Express never treats "join" as a tripId parameter.
  router.post(
    '/join',
    validate(joinTripBodySchema, 'body'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const result = await tripService.joinTripByCode(req.auth!.userId, req.body);
      res.status(200).json(result);
    }),
  );

  // Get trip details and full member roster (members only)
  router.get(
    '/:tripId',
    validate(tripIdParamSchema, 'params'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const trip = await tripService.getTripDetail(req.auth!.userId, req.params.tripId as string);
      res.status(200).json({ trip });
    }),
  );

  // Leave a trip (promotes earliest remaining member if owner leaves, or ends trip if empty)
  router.post(
    '/:tripId/leave',
    validate(tripIdParamSchema, 'params'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const result = await tripService.leaveTrip(req.auth!.userId, req.params.tripId as string);
      res.status(200).json(result);
    }),
  );

  return router;
}

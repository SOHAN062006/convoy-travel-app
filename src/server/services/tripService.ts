import type {
  LeaveTripResult,
  TripDetail,
  TripRepository,
  TripSummary,
} from '../../db/queries/trips.ts';
import { JoinCodeCollisionError } from '../../db/queries/trips.ts';
import type { TripRow } from '../../db/schema.ts';
import type { AppConfig } from '../config.ts';
import { ConflictError, NotFoundError } from '../errors.ts';
import { generateJoinCode } from '../joinCode.ts';
import type { RealtimePublisher } from '../realtime/index.ts';
import type { CreateTripInput, JoinTripInput } from '../validators.ts';

const MAX_JOIN_CODE_ATTEMPTS = 5;

export interface TripService {
  createTrip(ownerId: string, input: CreateTripInput): Promise<TripRow>;
  joinTripByCode(
    userId: string,
    input: JoinTripInput,
  ): Promise<{ trip: TripRow; membership: { id: string; role: 'member'; joinedAt: Date } }>;
  leaveTrip(userId: string, tripId: string): Promise<LeaveTripResult>;
  listMyTrips(userId: string): Promise<TripSummary[]>;
  getTripDetail(userId: string, tripId: string): Promise<TripDetail>;
}

export function createTripService(
  tripRepo: TripRepository,
  config: AppConfig,
  publisher: RealtimePublisher,
): TripService {
  return {
    async createTrip(ownerId: string, input: CreateTripInput): Promise<TripRow> {
      let lastError: unknown;

      for (let attempt = 0; attempt < MAX_JOIN_CODE_ATTEMPTS; attempt += 1) {
        const joinCode = generateJoinCode(config.joinCodeLength);
        try {
          const trip = await tripRepo.createTripWithOwner({
            name: input.name,
            description: input.description ?? null,
            ownerId,
            joinCode,
          });

          await publisher.publish({
            type: 'trip:created',
            tripId: trip.id,
            occurredAt: new Date().toISOString(),
            payload: { ownerId, name: trip.name },
          });

          return trip;
        } catch (error) {
          if (error instanceof JoinCodeCollisionError) {
            lastError = error;
            continue;
          }
          throw error;
        }
      }

      throw new ConflictError(
        'Could not allocate a unique join code. Please try again.',
      );
    },

    async joinTripByCode(
      userId: string,
      input: JoinTripInput,
    ): Promise<{ trip: TripRow; membership: { id: string; role: 'member'; joinedAt: Date } }> {
      const trip = await tripRepo.findTripByJoinCode(input.joinCode);
      if (!trip || trip.status !== 'active') {
        throw new NotFoundError('No active trip found with that join code.');
      }

      const membership = await tripRepo.addMember(trip.id, userId, 'member');

      await publisher.publish({
        type: 'trip:member_joined',
        tripId: trip.id,
        occurredAt: new Date().toISOString(),
        payload: { userId, membershipId: membership.id },
      });

      return {
        trip,
        membership: {
          id: membership.id,
          role: 'member',
          joinedAt: membership.joinedAt,
        },
      };
    },

    async leaveTrip(userId: string, tripId: string): Promise<LeaveTripResult> {
      const result = await tripRepo.leaveTripTransactional(tripId, userId);

      await publisher.publish({
        type: result.tripEnded ? 'trip:ended' : 'trip:member_left',
        tripId,
        occurredAt: new Date().toISOString(),
        payload: {
          userId,
          tripEnded: result.tripEnded,
          newOwnerId: result.newOwnerId,
        },
      });

      return result;
    },

    async listMyTrips(userId: string): Promise<TripSummary[]> {
      return tripRepo.listTripsForUser(userId);
    },

    async getTripDetail(userId: string, tripId: string): Promise<TripDetail> {
      const detail = await tripRepo.getTripDetailForMember(tripId, userId);
      if (!detail) {
        throw new NotFoundError('Trip not found.');
      }
      return detail;
    },
  };
}

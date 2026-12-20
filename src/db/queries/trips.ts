import { and, asc, eq, ne } from 'drizzle-orm';
import { db } from '../index.ts';
import {
  tripMembers,
  trips,
  users,
  type TripRole,
  type TripRow,
  type TripStatus,
} from '../schema.ts';
import {
  ConflictError,
  DatabaseError,
  NotFoundError,
  extractPgErrorCode,
} from '../../server/errors.ts';
import { logger } from '../../server/logger.ts';

export interface TripSummary {
  id: string;
  name: string;
  description: string | null;
  joinCode: string;
  ownerId: string;
  status: TripStatus;
  role: TripRole;
  joinedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface TripMemberView {
  id: string;
  userId: string;
  email: string;
  displayName: string;
  role: TripRole;
  joinedAt: Date;
}

export interface TripDetail {
  id: string;
  name: string;
  description: string | null;
  joinCode: string;
  ownerId: string;
  status: TripStatus;
  createdAt: Date;
  updatedAt: Date;
  members: TripMemberView[];
}

export interface LeaveTripResult {
  left: true;
  tripId: string;
  tripEnded: boolean;
  newOwnerId: string | null;
}

export interface CreateTripParams {
  name: string;
  description: string | null;
  ownerId: string;
  joinCode: string;
}

export class JoinCodeCollisionError extends Error {
  constructor() {
    super('Generated join code collided with an existing trip');
    this.name = 'JoinCodeCollisionError';
  }
}

export interface TripMemberLocationRow {
  userId: string;
  displayName: string;
  role: TripRole;
  lastLat: number | null;
  lastLng: number | null;
  lastLocationAt: Date | null;
  lastSeenAt: Date | null;
}

export interface ActiveMembership {
  memberId: string;
  role: TripRole;
  displayName: string;
}

export interface MemberLastLocation {
  lat: number;
  lng: number;
  timestamp: Date;
}

export interface TripRepository {
  createTripWithOwner(params: CreateTripParams): Promise<TripRow>;
  findTripByJoinCode(joinCode: string): Promise<TripRow | null>;
  addMember(tripId: string, userId: string, role: TripRole): Promise<{ id: string; joinedAt: Date }>;
  listTripsForUser(userId: string): Promise<TripSummary[]>;
  getTripDetailForMember(tripId: string, userId: string): Promise<TripDetail | null>;
  leaveTripTransactional(tripId: string, userId: string): Promise<LeaveTripResult>;
  isUserMemberOfActiveTrip(tripId: string, userId: string): Promise<ActiveMembership | null>;
  updateMemberLocation(
    tripId: string,
    userId: string,
    location: { lat: number; lng: number; timestamp: Date },
  ): Promise<boolean>;
  touchMemberLastSeen(tripId: string, userId: string, seenAt: Date): Promise<void>;
  getTripMemberLocations(tripId: string): Promise<TripMemberLocationRow[]>;
  getMemberLastLocation(tripId: string, userId: string): Promise<MemberLastLocation | null>;
}

export const pgTripRepository: TripRepository = {
  async createTripWithOwner(params: CreateTripParams): Promise<TripRow> {
    try {
      return await db.transaction(async (tx) => {
        const [trip] = await tx
          .insert(trips)
          .values({
            name: params.name,
            description: params.description,
            ownerId: params.ownerId,
            joinCode: params.joinCode,
            status: 'active',
          })
          .returning();

        if (!trip) {
          throw new DatabaseError('Failed to create trip.');
        }

        await tx.insert(tripMembers).values({
          tripId: trip.id,
          userId: params.ownerId,
          role: 'owner',
        });

        return trip;
      });
    } catch (error) {
      if (error instanceof DatabaseError) {
        throw error;
      }
      const { code, constraint } = extractPgErrorCode(error);
      if (code === '23505' && constraint === 'trips_join_code_uidx') {
        throw new JoinCodeCollisionError();
      }
      logger.error('db_create_trip_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async findTripByJoinCode(joinCode: string): Promise<TripRow | null> {
    try {
      const [trip] = await db.select().from(trips).where(eq(trips.joinCode, joinCode)).limit(1);
      return trip ?? null;
    } catch (error) {
      logger.error('db_find_trip_by_join_code_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async addMember(
    tripId: string,
    userId: string,
    role: TripRole,
  ): Promise<{ id: string; joinedAt: Date }> {
    try {
      const [membership] = await db
        .insert(tripMembers)
        .values({
          tripId,
          userId,
          role,
        })
        .returning({
          id: tripMembers.id,
          joinedAt: tripMembers.joinedAt,
        });

      if (!membership) {
        throw new DatabaseError('Failed to add trip member.');
      }
      return membership;
    } catch (error) {
      if (error instanceof DatabaseError) {
        throw error;
      }
      const { code } = extractPgErrorCode(error);
      if (code === '23505') {
        throw new ConflictError('You are already a member of this trip.');
      }
      if (code === '23503') {
        throw new NotFoundError('Trip or user not found.');
      }
      logger.error('db_add_trip_member_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async listTripsForUser(userId: string): Promise<TripSummary[]> {
    try {
      const rows = await db
        .select({
          id: trips.id,
          name: trips.name,
          description: trips.description,
          joinCode: trips.joinCode,
          ownerId: trips.ownerId,
          status: trips.status,
          role: tripMembers.role,
          joinedAt: tripMembers.joinedAt,
          createdAt: trips.createdAt,
          updatedAt: trips.updatedAt,
        })
        .from(tripMembers)
        .innerJoin(trips, eq(tripMembers.tripId, trips.id))
        .where(eq(tripMembers.userId, userId))
        .orderBy(asc(tripMembers.joinedAt));

      return rows.map((row) => ({
        ...row,
        status: row.status as TripStatus,
        role: row.role as TripRole,
      }));
    } catch (error) {
      logger.error('db_list_trips_for_user_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async getTripDetailForMember(tripId: string, userId: string): Promise<TripDetail | null> {
    try {
      const [membership] = await db
        .select({
          id: trips.id,
          name: trips.name,
          description: trips.description,
          joinCode: trips.joinCode,
          ownerId: trips.ownerId,
          status: trips.status,
          createdAt: trips.createdAt,
          updatedAt: trips.updatedAt,
        })
        .from(tripMembers)
        .innerJoin(trips, eq(tripMembers.tripId, trips.id))
        .where(and(eq(tripMembers.tripId, tripId), eq(tripMembers.userId, userId)))
        .limit(1);

      if (!membership) {
        return null;
      }

      const memberRows = await db
        .select({
          id: tripMembers.id,
          userId: users.id,
          email: users.email,
          displayName: users.displayName,
          role: tripMembers.role,
          joinedAt: tripMembers.joinedAt,
        })
        .from(tripMembers)
        .innerJoin(users, eq(tripMembers.userId, users.id))
        .where(eq(tripMembers.tripId, tripId))
        .orderBy(asc(tripMembers.joinedAt));

      return {
        ...membership,
        status: membership.status as TripStatus,
        members: memberRows.map((m) => ({
          ...m,
          role: m.role as TripRole,
        })),
      };
    } catch (error) {
      logger.error('db_get_trip_detail_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async leaveTripTransactional(tripId: string, userId: string): Promise<LeaveTripResult> {
    try {
      return await db.transaction(async (tx) => {
        const [removed] = await tx
          .delete(tripMembers)
          .where(and(eq(tripMembers.tripId, tripId), eq(tripMembers.userId, userId)))
          .returning({
            role: tripMembers.role,
          });

        if (!removed) {
          throw new NotFoundError('Trip not found or you are not a member of this trip.');
        }

        if (removed.role !== 'owner') {
          return {
            left: true,
            tripId,
            tripEnded: false,
            newOwnerId: null,
          };
        }

        // Owner left: promote the earliest-joined remaining member, or end the trip if empty.
        const [nextOwner] = await tx
          .select({
            id: tripMembers.id,
            userId: tripMembers.userId,
          })
          .from(tripMembers)
          .where(and(eq(tripMembers.tripId, tripId), ne(tripMembers.userId, userId)))
          .orderBy(asc(tripMembers.joinedAt))
          .limit(1);

        if (nextOwner) {
          await tx
            .update(tripMembers)
            .set({ role: 'owner' })
            .where(eq(tripMembers.id, nextOwner.id));

          await tx
            .update(trips)
            .set({ ownerId: nextOwner.userId, updatedAt: new Date() })
            .where(eq(trips.id, tripId));

          return {
            left: true,
            tripId,
            tripEnded: false,
            newOwnerId: nextOwner.userId,
          };
        }

        await tx
          .update(trips)
          .set({ status: 'ended', updatedAt: new Date() })
          .where(eq(trips.id, tripId));

        return {
          left: true,
          tripId,
          tripEnded: true,
          newOwnerId: null,
        };
      });
    } catch (error) {
      if (error instanceof NotFoundError || error instanceof DatabaseError) {
        throw error;
      }
      logger.error('db_leave_trip_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async isUserMemberOfActiveTrip(
    tripId: string,
    userId: string,
  ): Promise<ActiveMembership | null> {
    try {
      const [row] = await db
        .select({
          memberId: tripMembers.id,
          role: tripMembers.role,
          displayName: users.displayName,
        })
        .from(tripMembers)
        .innerJoin(trips, eq(tripMembers.tripId, trips.id))
        .innerJoin(users, eq(tripMembers.userId, users.id))
        .where(
          and(
            eq(tripMembers.tripId, tripId),
            eq(tripMembers.userId, userId),
            eq(trips.status, 'active'),
          ),
        )
        .limit(1);

      if (!row) {
        return null;
      }

      return {
        memberId: row.memberId,
        role: row.role as TripRole,
        displayName: row.displayName,
      };
    } catch (error) {
      logger.error('db_check_active_trip_member_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async updateMemberLocation(
    tripId: string,
    userId: string,
    location: { lat: number; lng: number; timestamp: Date },
  ): Promise<boolean> {
    try {
      const [updated] = await db
        .update(tripMembers)
        .set({
          lastLat: location.lat,
          lastLng: location.lng,
          lastLocationAt: location.timestamp,
          lastSeenAt: new Date(),
        })
        .where(and(eq(tripMembers.tripId, tripId), eq(tripMembers.userId, userId)))
        .returning({ id: tripMembers.id });

      return Boolean(updated);
    } catch (error) {
      logger.error('db_update_member_location_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async touchMemberLastSeen(tripId: string, userId: string, seenAt: Date): Promise<void> {
    try {
      await db
        .update(tripMembers)
        .set({ lastSeenAt: seenAt })
        .where(and(eq(tripMembers.tripId, tripId), eq(tripMembers.userId, userId)));
    } catch (error) {
      logger.error('db_touch_member_last_seen_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async getTripMemberLocations(tripId: string): Promise<TripMemberLocationRow[]> {
    try {
      const rows = await db
        .select({
          userId: tripMembers.userId,
          displayName: users.displayName,
          role: tripMembers.role,
          lastLat: tripMembers.lastLat,
          lastLng: tripMembers.lastLng,
          lastLocationAt: tripMembers.lastLocationAt,
          lastSeenAt: tripMembers.lastSeenAt,
        })
        .from(tripMembers)
        .innerJoin(users, eq(tripMembers.userId, users.id))
        .where(eq(tripMembers.tripId, tripId))
        .orderBy(asc(tripMembers.joinedAt));

      return rows.map((row) => ({
        ...row,
        role: row.role as TripRole,
      }));
    } catch (error) {
      logger.error('db_get_trip_member_locations_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async getMemberLastLocation(
    tripId: string,
    userId: string,
  ): Promise<MemberLastLocation | null> {
    try {
      const [row] = await db
        .select({
          lastLat: tripMembers.lastLat,
          lastLng: tripMembers.lastLng,
          lastLocationAt: tripMembers.lastLocationAt,
        })
        .from(tripMembers)
        .where(and(eq(tripMembers.tripId, tripId), eq(tripMembers.userId, userId)))
        .limit(1);

      if (!row || row.lastLat === null || row.lastLng === null || row.lastLocationAt === null) {
        return null;
      }

      return {
        lat: row.lastLat,
        lng: row.lastLng,
        timestamp: row.lastLocationAt,
      };
    } catch (error) {
      logger.error('db_get_member_last_location_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },
};

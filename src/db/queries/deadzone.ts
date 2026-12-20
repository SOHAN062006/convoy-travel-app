import { and, countDistinct, eq, gte, inArray, lte, max } from 'drizzle-orm';
import { db } from '../index.ts';
import {
  candidateDropoutEvents,
  routeSegments,
  segmentEstimates,
  type CandidateDropoutEventRow,
  type RouteSegmentRow,
  type SegmentClassification,
  type SegmentEstimateRow,
} from '../schema.ts';
import { DatabaseError } from '../../server/errors.ts';
import type { RouteSegmentCell } from '../../server/deadzone/geohash.ts';
import { logger } from '../../server/logger.ts';

export interface UpsertSegmentEstimateParams {
  segmentId: string;
  source: string;
  classification: SegmentClassification;
  nearbyTowerCount: number;
  searchRadiusMeters: number;
  nearestTowerDistanceMeters: number | null;
  confidence: number;
  isConfirmed: boolean;
}

export interface LogCandidateDropoutParams {
  segmentId: string;
  geohash: string;
  tripId: string;
  userId: string;
  lat: number;
  lng: number;
  lastLocationAt: Date;
  disconnectReason: string;
}

export interface SegmentDropoutStat {
  segmentId: string;
  distinctTripCount: number;
  lastDropoutAt: Date;
}

export interface ConfirmedSegmentState {
  segmentId: string;
  geohash: string;
  confirmedAt: Date | null;
  lastDropoutAt: Date | null;
}

export interface SegmentValidationUpdate {
  segmentId: string;
  isConfirmed: boolean;
  distinctTripCount: number;
  confirmedAt: Date | null;
  demotedAt: Date | null;
  lastDropoutAt: Date | null;
  validationUpdatedAt: Date;
}

export interface SegmentWarningCandidate {
  segmentId: string;
  geohash: string;
  centerLat: number;
  centerLng: number;
  isConfirmed: boolean;
  distinctTripCount: number;
  lastDropoutAt: Date | null;
  estimateClassification: SegmentClassification | null;
  estimateSource: string | null;
  estimateConfidence: number | null;
}

export interface DeadZoneRepository {
  upsertSegment(cell: RouteSegmentCell): Promise<RouteSegmentRow>;
  upsertSegmentEstimate(params: UpsertSegmentEstimateParams): Promise<SegmentEstimateRow>;
  logCandidateDropout(params: LogCandidateDropoutParams): Promise<CandidateDropoutEventRow>;
  getSegmentByGeohash(geohash: string): Promise<RouteSegmentRow | null>;
  getSegmentValidationStats(confirmationCutoff: Date, asOf: Date): Promise<SegmentDropoutStat[]>;
  getLatestDropoutTimestamps(segmentIds: string[]): Promise<Map<string, Date>>;
  getConfirmedSegments(): Promise<ConfirmedSegmentState[]>;
  applyValidationUpdates(updates: SegmentValidationUpdate[], markValidatedThrough: Date): Promise<number>;
  lookupSegmentsForWarning(geohashes: string[]): Promise<SegmentWarningCandidate[]>;
}

export const pgDeadZoneRepository: DeadZoneRepository = {
  async upsertSegment(cell: RouteSegmentCell): Promise<RouteSegmentRow> {
    try {
      const [row] = await db
        .insert(routeSegments)
        .values({
          geohash: cell.geohash,
          precision: cell.precision,
          centerLat: cell.centerLat,
          centerLng: cell.centerLng,
          minLat: cell.minLat,
          maxLat: cell.maxLat,
          minLng: cell.minLng,
          maxLng: cell.maxLng,
        })
        .onConflictDoUpdate({
          target: routeSegments.geohash,
          set: {
            // Keep existing row untouched; returning() always returns the canonical segment ID.
            geohash: cell.geohash,
          },
        })
        .returning();

      if (!row) {
        throw new DatabaseError('Failed to upsert route segment.');
      }
      return row;
    } catch (error) {
      if (error instanceof DatabaseError) {
        throw error;
      }
      logger.error('db_upsert_route_segment_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async upsertSegmentEstimate(
    params: UpsertSegmentEstimateParams,
  ): Promise<SegmentEstimateRow> {
    try {
      const [row] = await db
        .insert(segmentEstimates)
        .values({
          segmentId: params.segmentId,
          source: params.source,
          classification: params.classification,
          nearbyTowerCount: params.nearbyTowerCount,
          searchRadiusMeters: params.searchRadiusMeters,
          nearestTowerDistanceMeters: params.nearestTowerDistanceMeters,
          confidence: params.confidence,
          isConfirmed: params.isConfirmed,
          estimatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [segmentEstimates.segmentId, segmentEstimates.source],
          set: {
            classification: params.classification,
            nearbyTowerCount: params.nearbyTowerCount,
            searchRadiusMeters: params.searchRadiusMeters,
            nearestTowerDistanceMeters: params.nearestTowerDistanceMeters,
            confidence: params.confidence,
            isConfirmed: params.isConfirmed,
            estimatedAt: new Date(),
          },
        })
        .returning();

      if (!row) {
        throw new DatabaseError('Failed to upsert segment estimate.');
      }
      return row;
    } catch (error) {
      if (error instanceof DatabaseError) {
        throw error;
      }
      logger.error('db_upsert_segment_estimate_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async logCandidateDropout(
    params: LogCandidateDropoutParams,
  ): Promise<CandidateDropoutEventRow> {
    try {
      const [row] = await db
        .insert(candidateDropoutEvents)
        .values({
          segmentId: params.segmentId,
          geohash: params.geohash,
          tripId: params.tripId,
          userId: params.userId,
          lat: params.lat,
          lng: params.lng,
          lastLocationAt: params.lastLocationAt,
          disconnectReason: params.disconnectReason,
          validated: false,
        })
        .returning();

      if (!row) {
        throw new DatabaseError('Failed to log candidate dropout event.');
      }
      return row;
    } catch (error) {
      if (error instanceof DatabaseError) {
        throw error;
      }
      logger.error('db_log_candidate_dropout_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async getSegmentByGeohash(geohash: string): Promise<RouteSegmentRow | null> {
    try {
      const [row] = await db
        .select()
        .from(routeSegments)
        .where(eq(routeSegments.geohash, geohash))
        .limit(1);
      return row ?? null;
    } catch (error) {
      logger.error('db_get_segment_by_geohash_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async getSegmentValidationStats(
    confirmationCutoff: Date,
    asOf: Date,
  ): Promise<SegmentDropoutStat[]> {
    try {
      const rows = await db
        .select({
          segmentId: candidateDropoutEvents.segmentId,
          distinctTripCount: countDistinct(candidateDropoutEvents.tripId),
          lastDropoutAt: max(candidateDropoutEvents.occurredAt),
        })
        .from(candidateDropoutEvents)
        .where(
          and(
            gte(candidateDropoutEvents.occurredAt, confirmationCutoff),
            lte(candidateDropoutEvents.occurredAt, asOf),
          ),
        )
        .groupBy(candidateDropoutEvents.segmentId);

      return rows
        .filter((r) => r.lastDropoutAt !== null)
        .map((r) => ({
          segmentId: r.segmentId,
          distinctTripCount: Number(r.distinctTripCount),
          lastDropoutAt: r.lastDropoutAt as Date,
        }));
    } catch (error) {
      logger.error('db_get_segment_validation_stats_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async getLatestDropoutTimestamps(segmentIds: string[]): Promise<Map<string, Date>> {
    const result = new Map<string, Date>();
    if (segmentIds.length === 0) {
      return result;
    }
    try {
      const rows = await db
        .select({
          segmentId: candidateDropoutEvents.segmentId,
          lastDropoutAt: max(candidateDropoutEvents.occurredAt),
        })
        .from(candidateDropoutEvents)
        .where(inArray(candidateDropoutEvents.segmentId, segmentIds))
        .groupBy(candidateDropoutEvents.segmentId);

      for (const row of rows) {
        if (row.lastDropoutAt) {
          result.set(row.segmentId, row.lastDropoutAt);
        }
      }
      return result;
    } catch (error) {
      logger.error('db_get_latest_dropout_timestamps_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async getConfirmedSegments(): Promise<ConfirmedSegmentState[]> {
    try {
      const rows = await db
        .select({
          segmentId: routeSegments.id,
          geohash: routeSegments.geohash,
          confirmedAt: routeSegments.confirmedAt,
          lastDropoutAt: routeSegments.lastDropoutAt,
        })
        .from(routeSegments)
        .where(eq(routeSegments.isConfirmed, true));
      return rows;
    } catch (error) {
      logger.error('db_get_confirmed_segments_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async applyValidationUpdates(
    updates: SegmentValidationUpdate[],
    markValidatedThrough: Date,
  ): Promise<number> {
    try {
      return await db.transaction(async (tx) => {
        for (const u of updates) {
          await tx
            .update(routeSegments)
            .set({
              isConfirmed: u.isConfirmed,
              distinctTripCount: u.distinctTripCount,
              confirmedAt: u.confirmedAt,
              demotedAt: u.demotedAt,
              lastDropoutAt: u.lastDropoutAt,
              validationUpdatedAt: u.validationUpdatedAt,
            })
            .where(eq(routeSegments.id, u.segmentId));
        }

        const marked = await tx
          .update(candidateDropoutEvents)
          .set({ validated: true })
          .where(
            and(
              eq(candidateDropoutEvents.validated, false),
              lte(candidateDropoutEvents.occurredAt, markValidatedThrough),
            ),
          )
          .returning({ id: candidateDropoutEvents.id });

        return marked.length;
      });
    } catch (error) {
      logger.error('db_apply_validation_updates_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async lookupSegmentsForWarning(geohashes: string[]): Promise<SegmentWarningCandidate[]> {
    if (geohashes.length === 0) {
      return [];
    }
    try {
      const rows = await db
        .select({
          segmentId: routeSegments.id,
          geohash: routeSegments.geohash,
          centerLat: routeSegments.centerLat,
          centerLng: routeSegments.centerLng,
          isConfirmed: routeSegments.isConfirmed,
          distinctTripCount: routeSegments.distinctTripCount,
          lastDropoutAt: routeSegments.lastDropoutAt,
          estimateClassification: segmentEstimates.classification,
          estimateSource: segmentEstimates.source,
          estimateConfidence: segmentEstimates.confidence,
        })
        .from(routeSegments)
        .leftJoin(segmentEstimates, eq(segmentEstimates.segmentId, routeSegments.id))
        .where(inArray(routeSegments.geohash, geohashes));

      // Collapse potential multiple estimate sources per segment, preferring confirmed or estimated_dead_zone.
      const byGeohash = new Map<string, SegmentWarningCandidate>();
      for (const row of rows) {
        const existing = byGeohash.get(row.geohash);
        const candidate: SegmentWarningCandidate = {
          segmentId: row.segmentId,
          geohash: row.geohash,
          centerLat: row.centerLat,
          centerLng: row.centerLng,
          isConfirmed: row.isConfirmed,
          distinctTripCount: row.distinctTripCount,
          lastDropoutAt: row.lastDropoutAt,
          estimateClassification: (row.estimateClassification as SegmentClassification | null) ?? null,
          estimateSource: row.estimateSource ?? null,
          estimateConfidence: row.estimateConfidence ?? null,
        };
        if (!existing) {
          byGeohash.set(row.geohash, candidate);
          continue;
        }
        const existingIsDead = existing.estimateClassification === 'estimated_dead_zone';
        const nextIsDead = candidate.estimateClassification === 'estimated_dead_zone';
        if (nextIsDead && (!existingIsDead || (candidate.estimateConfidence ?? 0) > (existing.estimateConfidence ?? 0))) {
          byGeohash.set(row.geohash, candidate);
        }
      }

      return Array.from(byGeohash.values());
    } catch (error) {
      logger.error('db_lookup_segments_for_warning_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },
};

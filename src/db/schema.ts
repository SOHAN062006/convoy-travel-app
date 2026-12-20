import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Users table.
 * - Supports email + bcrypt password auth (primary Stage 1 flow).
 * - Includes nullable firebase_uid so Google/Firebase ID tokens can also map
 *   cleanly to the same canonical user records.
 */
export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    passwordHash: text('password_hash'),
    firebaseUid: text('firebase_uid'),
    displayName: text('display_name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('users_email_uidx').on(table.email),
    uniqueIndex('users_firebase_uid_uidx').on(table.firebaseUid),
  ],
);

/**
 * Trips table.
 * - No hardcoded cap on the number of trips per user or globally.
 * - join_code is globally unique and indexed for O(log N) lookup.
 */
export const trips = pgTable(
  'trips',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    description: text('description'),
    joinCode: text('join_code').notNull(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    status: text('status').notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('trips_join_code_uidx').on(table.joinCode),
    index('trips_owner_id_idx').on(table.ownerId),
    check('trips_status_check', sql`${table.status} IN ('active', 'ended')`),
  ],
);

/**
 * Trip memberships join table.
 * - Unbounded many-to-many relationship: a trip can have any number of members.
 * - Composite unique index prevents duplicate memberships under concurrent joins.
 * - Separate indexes on trip_id and user_id keep both roster and "my trips" queries fast.
 * - Stores each member's latest known location and last_seen_at so reconnect snapshots
 *   and "last seen" state survive server restarts (append-only route history can be
 *   added in a future partitioned table without altering this schema).
 */
export const tripMembers = pgTable(
  'trip_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tripId: uuid('trip_id')
      .notNull()
      .references(() => trips.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('member'),
    joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
    lastLat: doublePrecision('last_lat'),
    lastLng: doublePrecision('last_lng'),
    lastLocationAt: timestamp('last_location_at', { withTimezone: true }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('trip_members_trip_user_uidx').on(table.tripId, table.userId),
    index('trip_members_trip_id_idx').on(table.tripId),
    index('trip_members_user_id_idx').on(table.userId),
    check('trip_members_role_check', sql`${table.role} IN ('owner', 'member')`),
    check(
      'trip_members_last_lat_check',
      sql`${table.lastLat} IS NULL OR (${table.lastLat} >= -90 AND ${table.lastLat} <= 90)`,
    ),
    check(
      'trip_members_last_lng_check',
      sql`${table.lastLng} IS NULL OR (${table.lastLng} >= -180 AND ${table.lastLng} <= 180)`,
    ),
  ],
);

export const usersRelations = relations(users, ({ many }) => ({
  ownedTrips: many(trips),
  memberships: many(tripMembers),
}));

export const tripsRelations = relations(trips, ({ one, many }) => ({
  owner: one(users, {
    fields: [trips.ownerId],
    references: [users.id],
  }),
  members: many(tripMembers),
}));

export const tripMembersRelations = relations(tripMembers, ({ one }) => ({
  trip: one(trips, {
    fields: [tripMembers.tripId],
    references: [trips.id],
  }),
  user: one(users, {
    fields: [tripMembers.userId],
    references: [users.id],
  }),
}));

/**
 * Fixed-size geographic grid segments (Base32 geohash cells).
 * Reports from different trips passing over the same stretch of road land
 * in the exact same segment row via the unique `geohash` index.
 */
export const routeSegments = pgTable(
  'route_segments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    geohash: text('geohash').notNull(),
    precision: integer('precision').notNull(),
    centerLat: doublePrecision('center_lat').notNull(),
    centerLng: doublePrecision('center_lng').notNull(),
    minLat: doublePrecision('min_lat').notNull(),
    maxLat: doublePrecision('max_lat').notNull(),
    minLng: doublePrecision('min_lng').notNull(),
    maxLng: doublePrecision('max_lng').notNull(),
    isConfirmed: boolean('is_confirmed').notNull().default(false),
    distinctTripCount: integer('distinct_trip_count').notNull().default(0),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    demotedAt: timestamp('demoted_at', { withTimezone: true }),
    lastDropoutAt: timestamp('last_dropout_at', { withTimezone: true }),
    validationUpdatedAt: timestamp('validation_updated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('route_segments_geohash_uidx').on(table.geohash),
    index('route_segments_precision_geohash_idx').on(table.precision, table.geohash),
    index('route_segments_is_confirmed_idx').on(table.isConfirmed),
    check('route_segments_precision_check', sql`${table.precision} >= 1 AND ${table.precision} <= 12`),
    check(
      'route_segments_center_lat_check',
      sql`${table.centerLat} >= -90 AND ${table.centerLat} <= 90`,
    ),
    check(
      'route_segments_center_lng_check',
      sql`${table.centerLng} >= -180 AND ${table.centerLng} <= 180`,
    ),
    check('route_segments_distinct_trip_count_check', sql`${table.distinctTripCount} >= 0`),
  ],
);

/**
 * Heuristic baseline coverage estimates per segment (e.g. OpenCelliD tower density).
 * Explicitly kept separate from confirmed dead zones via `source` and `is_confirmed = false`.
 */
export const segmentEstimates = pgTable(
  'segment_estimates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    segmentId: uuid('segment_id')
      .notNull()
      .references(() => routeSegments.id, { onDelete: 'cascade' }),
    source: text('source').notNull(),
    classification: text('classification').notNull(),
    nearbyTowerCount: integer('nearby_tower_count').notNull().default(0),
    searchRadiusMeters: integer('search_radius_meters').notNull(),
    nearestTowerDistanceMeters: doublePrecision('nearest_tower_distance_meters'),
    confidence: doublePrecision('confidence').notNull(),
    isConfirmed: boolean('is_confirmed').notNull().default(false),
    estimatedAt: timestamp('estimated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('segment_estimates_segment_source_uidx').on(table.segmentId, table.source),
    index('segment_estimates_classification_idx').on(table.classification),
    check(
      'segment_estimates_classification_check',
      sql`${table.classification} IN ('estimated_dead_zone', 'likely_covered', 'unknown')`,
    ),
    check(
      'segment_estimates_confidence_check',
      sql`${table.confidence} >= 0 AND ${table.confidence} <= 1`,
    ),
  ],
);

/**
 * Raw unvalidated abrupt-disconnect events logged for Stage 5 analysis.
 * Records `trip_id` (not just `user_id`) so Stage 5 can verify independent trips
 * before promoting any segment to a confirmed dead zone.
 */
export const candidateDropoutEvents = pgTable(
  'candidate_dropout_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    segmentId: uuid('segment_id')
      .notNull()
      .references(() => routeSegments.id, { onDelete: 'restrict' }),
    geohash: text('geohash').notNull(),
    tripId: uuid('trip_id')
      .notNull()
      .references(() => trips.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    lastLocationAt: timestamp('last_location_at', { withTimezone: true }).notNull(),
    disconnectReason: text('disconnect_reason').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).defaultNow().notNull(),
    validated: boolean('validated').notNull().default(false),
  },
  (table) => [
    index('candidate_dropout_events_geohash_idx').on(table.geohash),
    index('candidate_dropout_events_segment_id_idx').on(table.segmentId),
    index('candidate_dropout_events_trip_id_idx').on(table.tripId),
    index('candidate_dropout_events_segment_trip_idx').on(table.segmentId, table.tripId),
    index('candidate_dropout_events_occurred_at_idx').on(table.occurredAt),
    check('candidate_dropout_events_lat_check', sql`${table.lat} >= -90 AND ${table.lat} <= 90`),
    check('candidate_dropout_events_lng_check', sql`${table.lng} >= -180 AND ${table.lng} <= 180`),
  ],
);

export const routeSegmentsRelations = relations(routeSegments, ({ many }) => ({
  estimates: many(segmentEstimates),
  dropoutEvents: many(candidateDropoutEvents),
}));

export const segmentEstimatesRelations = relations(segmentEstimates, ({ one }) => ({
  segment: one(routeSegments, {
    fields: [segmentEstimates.segmentId],
    references: [routeSegments.id],
  }),
}));

export const candidateDropoutEventsRelations = relations(candidateDropoutEvents, ({ one }) => ({
  segment: one(routeSegments, {
    fields: [candidateDropoutEvents.segmentId],
    references: [routeSegments.id],
  }),
  trip: one(trips, {
    fields: [candidateDropoutEvents.tripId],
    references: [trips.id],
  }),
  user: one(users, {
    fields: [candidateDropoutEvents.userId],
    references: [users.id],
  }),
}));

export type UserRow = typeof users.$inferSelect;
export type TripRow = typeof trips.$inferSelect;
export type TripMemberRow = typeof tripMembers.$inferSelect;
export type RouteSegmentRow = typeof routeSegments.$inferSelect;
export type SegmentEstimateRow = typeof segmentEstimates.$inferSelect;
export type CandidateDropoutEventRow = typeof candidateDropoutEvents.$inferSelect;
export type TripRole = 'owner' | 'member';
export type TripStatus = 'active' | 'ended';
export type SegmentClassification = 'estimated_dead_zone' | 'likely_covered' | 'unknown';

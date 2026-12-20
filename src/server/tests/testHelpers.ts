import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  ConfirmedSegmentState,
  DeadZoneRepository,
  LogCandidateDropoutParams,
  SegmentDropoutStat,
  SegmentValidationUpdate,
  SegmentWarningCandidate,
  UpsertSegmentEstimateParams,
} from '../../db/queries/deadzone.ts';
import type {
  CreateTripParams,
  LeaveTripResult,
  MemberLastLocation,
  TripDetail,
  TripRepository,
  TripSummary,
} from '../../db/queries/trips.ts';
import { JoinCodeCollisionError } from '../../db/queries/trips.ts';
import type { CreateUserParams, UserRepository } from '../../db/queries/users.ts';
import type {
  CandidateDropoutEventRow,
  RouteSegmentRow,
  SegmentEstimateRow,
  TripMemberRow,
  TripRole,
  TripRow,
  TripStatus,
  UserRow,
} from '../../db/schema.ts';
import { createApp } from '../app.ts';
import { loadConfig, type AppConfig } from '../config.ts';
import type { RouteSegmentCell } from '../deadzone/geohash.ts';
import { ConflictError, NotFoundError } from '../errors.ts';
import { silentLogger } from '../logger.ts';
import {
  attachRealtime,
  createDeferredRealtimePublisher,
  type RealtimeEvent,
  type RealtimePublisher,
} from '../realtime/index.ts';
import { createAuthService } from '../services/authService.ts';

export class InMemoryUserRepository implements UserRepository {
  public readonly usersById = new Map<string, UserRow>();

  async findByEmail(email: string): Promise<UserRow | null> {
    for (const user of this.usersById.values()) {
      if (user.email === email) {
        return user;
      }
    }
    return null;
  }

  async findById(id: string): Promise<UserRow | null> {
    return this.usersById.get(id) ?? null;
  }

  async createUser(params: CreateUserParams): Promise<UserRow> {
    const existing = await this.findByEmail(params.email);
    if (existing) {
      throw new ConflictError('An account with this email already exists.');
    }
    const now = new Date();
    const user: UserRow = {
      id: crypto.randomUUID(),
      email: params.email,
      passwordHash: params.passwordHash,
      firebaseUid: null,
      displayName: params.displayName,
      createdAt: now,
      updatedAt: now,
    };
    this.usersById.set(user.id, user);
    return user;
  }

  async upsertFirebaseUser(
    firebaseUid: string,
    email: string,
    displayName: string,
  ): Promise<UserRow> {
    for (const user of this.usersById.values()) {
      if (user.firebaseUid === firebaseUid) {
        user.email = email.trim().toLowerCase();
        user.updatedAt = new Date();
        return user;
      }
    }
    const now = new Date();
    const user: UserRow = {
      id: crypto.randomUUID(),
      email: email.trim().toLowerCase(),
      passwordHash: null,
      firebaseUid,
      displayName,
      createdAt: now,
      updatedAt: now,
    };
    this.usersById.set(user.id, user);
    return user;
  }
}

export class InMemoryTripRepository implements TripRepository {
  public readonly tripsById = new Map<string, TripRow>();
  public readonly members: TripMemberRow[] = [];
  private joinSequence = 0;

  constructor(private readonly userRepo: InMemoryUserRepository) {}

  async createTripWithOwner(params: CreateTripParams): Promise<TripRow> {
    for (const existing of this.tripsById.values()) {
      if (existing.joinCode === params.joinCode) {
        throw new JoinCodeCollisionError();
      }
    }

    const now = new Date();
    const trip: TripRow = {
      id: crypto.randomUUID(),
      name: params.name,
      description: params.description,
      joinCode: params.joinCode,
      ownerId: params.ownerId,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
    this.tripsById.set(trip.id, trip);
    this.members.push({
      id: crypto.randomUUID(),
      tripId: trip.id,
      userId: params.ownerId,
      role: 'owner',
      joinedAt: new Date(Date.now() + this.joinSequence++),
      lastLat: null,
      lastLng: null,
      lastLocationAt: null,
      lastSeenAt: null,
    });
    return trip;
  }

  async findTripByJoinCode(joinCode: string): Promise<TripRow | null> {
    for (const trip of this.tripsById.values()) {
      if (trip.joinCode === joinCode) {
        return trip;
      }
    }
    return null;
  }

  async addMember(
    tripId: string,
    userId: string,
    role: TripRole,
  ): Promise<{ id: string; joinedAt: Date }> {
    const duplicate = this.members.find((m) => m.tripId === tripId && m.userId === userId);
    if (duplicate) {
      throw new ConflictError('You are already a member of this trip.');
    }
    const row: TripMemberRow = {
      id: crypto.randomUUID(),
      tripId,
      userId,
      role,
      joinedAt: new Date(Date.now() + this.joinSequence++),
      lastLat: null,
      lastLng: null,
      lastLocationAt: null,
      lastSeenAt: null,
    };
    this.members.push(row);
    return { id: row.id, joinedAt: row.joinedAt };
  }

  async listTripsForUser(userId: string): Promise<TripSummary[]> {
    return this.members
      .filter((m) => m.userId === userId)
      .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime())
      .map((m) => {
        const trip = this.tripsById.get(m.tripId)!;
        return {
          id: trip.id,
          name: trip.name,
          description: trip.description,
          joinCode: trip.joinCode,
          ownerId: trip.ownerId,
          status: trip.status as TripStatus,
          role: m.role as TripRole,
          joinedAt: m.joinedAt,
          createdAt: trip.createdAt,
          updatedAt: trip.updatedAt,
        };
      });
  }

  async getTripDetailForMember(tripId: string, userId: string): Promise<TripDetail | null> {
    const caller = this.members.find((m) => m.tripId === tripId && m.userId === userId);
    if (!caller) {
      return null;
    }
    const trip = this.tripsById.get(tripId);
    if (!trip) {
      return null;
    }
    const roster = this.members
      .filter((m) => m.tripId === tripId)
      .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime())
      .map((m) => {
        const user = this.userRepo.usersById.get(m.userId)!;
        return {
          id: m.id,
          userId: user.id,
          email: user.email,
          displayName: user.displayName,
          role: m.role as TripRole,
          joinedAt: m.joinedAt,
        };
      });

    return {
      id: trip.id,
      name: trip.name,
      description: trip.description,
      joinCode: trip.joinCode,
      ownerId: trip.ownerId,
      status: trip.status as TripStatus,
      createdAt: trip.createdAt,
      updatedAt: trip.updatedAt,
      members: roster,
    };
  }

  async leaveTripTransactional(tripId: string, userId: string): Promise<LeaveTripResult> {
    const idx = this.members.findIndex((m) => m.tripId === tripId && m.userId === userId);
    if (idx === -1) {
      throw new NotFoundError('Trip not found or you are not a member of this trip.');
    }
    const [removed] = this.members.splice(idx, 1);
    if (removed.role !== 'owner') {
      return { left: true, tripId, tripEnded: false, newOwnerId: null };
    }

    const remaining = this.members
      .filter((m) => m.tripId === tripId)
      .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime());

    const trip = this.tripsById.get(tripId)!;
    if (remaining.length > 0) {
      remaining[0].role = 'owner';
      trip.ownerId = remaining[0].userId;
      trip.updatedAt = new Date();
      return { left: true, tripId, tripEnded: false, newOwnerId: remaining[0].userId };
    }

    trip.status = 'ended';
    trip.updatedAt = new Date();
    return { left: true, tripId, tripEnded: true, newOwnerId: null };
  }

  async isUserMemberOfActiveTrip(
    tripId: string,
    userId: string,
  ): Promise<{ memberId: string; role: TripRole; displayName: string } | null> {
    const trip = this.tripsById.get(tripId);
    if (!trip || trip.status !== 'active') {
      return null;
    }
    const member = this.members.find((m) => m.tripId === tripId && m.userId === userId);
    if (!member) {
      return null;
    }
    const user = this.userRepo.usersById.get(userId);
    if (!user) {
      return null;
    }
    return {
      memberId: member.id,
      role: member.role as TripRole,
      displayName: user.displayName,
    };
  }

  async updateMemberLocation(
    tripId: string,
    userId: string,
    location: { lat: number; lng: number; timestamp: Date },
  ): Promise<boolean> {
    const member = this.members.find((m) => m.tripId === tripId && m.userId === userId);
    if (!member) {
      return false;
    }
    member.lastLat = location.lat;
    member.lastLng = location.lng;
    member.lastLocationAt = location.timestamp;
    member.lastSeenAt = new Date();
    return true;
  }

  async touchMemberLastSeen(tripId: string, userId: string, seenAt: Date): Promise<void> {
    const member = this.members.find((m) => m.tripId === tripId && m.userId === userId);
    if (member) {
      member.lastSeenAt = seenAt;
    }
  }

  async getTripMemberLocations(tripId: string) {
    return this.members
      .filter((m) => m.tripId === tripId)
      .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime())
      .map((m) => {
        const user = this.userRepo.usersById.get(m.userId)!;
        return {
          userId: m.userId,
          displayName: user.displayName,
          role: m.role as TripRole,
          lastLat: m.lastLat,
          lastLng: m.lastLng,
          lastLocationAt: m.lastLocationAt,
          lastSeenAt: m.lastSeenAt,
        };
      });
  }
  async getMemberLastLocation(
    tripId: string,
    userId: string,
  ): Promise<MemberLastLocation | null> {
    const member = this.members.find((m) => m.tripId === tripId && m.userId === userId);
    if (
      !member ||
      member.lastLat === null ||
      member.lastLng === null ||
      member.lastLocationAt === null
    ) {
      return null;
    }
    return {
      lat: member.lastLat,
      lng: member.lastLng,
      timestamp: member.lastLocationAt,
    };
  }
}

export class InMemoryDeadZoneRepository implements DeadZoneRepository {
  public readonly segmentsByGeohash = new Map<string, RouteSegmentRow>();
  public readonly estimatesByKey = new Map<string, SegmentEstimateRow>();
  public readonly dropoutEvents: CandidateDropoutEventRow[] = [];

  async upsertSegment(cell: RouteSegmentCell): Promise<RouteSegmentRow> {
    const existing = this.segmentsByGeohash.get(cell.geohash);
    if (existing) {
      return existing;
    }
    const row: RouteSegmentRow = {
      id: crypto.randomUUID(),
      geohash: cell.geohash,
      precision: cell.precision,
      centerLat: cell.centerLat,
      centerLng: cell.centerLng,
      minLat: cell.minLat,
      maxLat: cell.maxLat,
      minLng: cell.minLng,
      maxLng: cell.maxLng,
      isConfirmed: false,
      distinctTripCount: 0,
      confirmedAt: null,
      demotedAt: null,
      lastDropoutAt: null,
      validationUpdatedAt: null,
      createdAt: new Date(),
    };
    this.segmentsByGeohash.set(cell.geohash, row);
    return row;
  }

  async upsertSegmentEstimate(
    params: UpsertSegmentEstimateParams,
  ): Promise<SegmentEstimateRow> {
    const key = `${params.segmentId}:${params.source}`;
    const existing = this.estimatesByKey.get(key);
    const row: SegmentEstimateRow = {
      id: existing?.id ?? crypto.randomUUID(),
      segmentId: params.segmentId,
      source: params.source,
      classification: params.classification,
      nearbyTowerCount: params.nearbyTowerCount,
      searchRadiusMeters: params.searchRadiusMeters,
      nearestTowerDistanceMeters: params.nearestTowerDistanceMeters,
      confidence: params.confidence,
      isConfirmed: params.isConfirmed,
      estimatedAt: new Date(),
    };
    this.estimatesByKey.set(key, row);
    return row;
  }

  async logCandidateDropout(
    params: LogCandidateDropoutParams & { occurredAt?: Date },
  ): Promise<CandidateDropoutEventRow> {
    const row: CandidateDropoutEventRow = {
      id: crypto.randomUUID(),
      segmentId: params.segmentId,
      geohash: params.geohash,
      tripId: params.tripId,
      userId: params.userId,
      lat: params.lat,
      lng: params.lng,
      lastLocationAt: params.lastLocationAt,
      disconnectReason: params.disconnectReason,
      occurredAt: params.occurredAt ?? new Date(),
      validated: false,
    };
    this.dropoutEvents.push(row);
    return row;
  }

  async getSegmentByGeohash(geohash: string): Promise<RouteSegmentRow | null> {
    return this.segmentsByGeohash.get(geohash) ?? null;
  }

  async getSegmentValidationStats(
    confirmationCutoff: Date,
    asOf: Date,
  ): Promise<SegmentDropoutStat[]> {
    const bySeg = new Map<string, { trips: Set<string>; latest: Date }>();
    for (const ev of this.dropoutEvents) {
      if (ev.occurredAt.getTime() < confirmationCutoff.getTime() || ev.occurredAt.getTime() > asOf.getTime()) {
        continue;
      }
      const entry = bySeg.get(ev.segmentId) ?? { trips: new Set<string>(), latest: ev.occurredAt };
      entry.trips.add(ev.tripId);
      if (ev.occurredAt.getTime() > entry.latest.getTime()) {
        entry.latest = ev.occurredAt;
      }
      bySeg.set(ev.segmentId, entry);
    }
    return Array.from(bySeg.entries()).map(([segmentId, entry]) => ({
      segmentId,
      distinctTripCount: entry.trips.size,
      lastDropoutAt: entry.latest,
    }));
  }

  async getLatestDropoutTimestamps(segmentIds: string[]): Promise<Map<string, Date>> {
    const allowed = new Set(segmentIds);
    const result = new Map<string, Date>();
    for (const ev of this.dropoutEvents) {
      if (!allowed.has(ev.segmentId)) continue;
      const prev = result.get(ev.segmentId);
      if (!prev || ev.occurredAt.getTime() > prev.getTime()) {
        result.set(ev.segmentId, ev.occurredAt);
      }
    }
    return result;
  }

  async getConfirmedSegments(): Promise<ConfirmedSegmentState[]> {
    return Array.from(this.segmentsByGeohash.values())
      .filter((s) => s.isConfirmed)
      .map((s) => ({
        segmentId: s.id,
        geohash: s.geohash,
        confirmedAt: s.confirmedAt,
        lastDropoutAt: s.lastDropoutAt,
      }));
  }

  async applyValidationUpdates(
    updates: SegmentValidationUpdate[],
    markValidatedThrough: Date,
  ): Promise<number> {
    const byId = new Map<string, RouteSegmentRow>();
    for (const seg of this.segmentsByGeohash.values()) {
      byId.set(seg.id, seg);
    }
    for (const u of updates) {
      const seg = byId.get(u.segmentId);
      if (!seg) continue;
      seg.isConfirmed = u.isConfirmed;
      seg.distinctTripCount = u.distinctTripCount;
      seg.confirmedAt = u.confirmedAt;
      seg.demotedAt = u.demotedAt;
      seg.lastDropoutAt = u.lastDropoutAt;
      seg.validationUpdatedAt = u.validationUpdatedAt;
    }

    let marked = 0;
    for (const ev of this.dropoutEvents) {
      if (!ev.validated && ev.occurredAt.getTime() <= markValidatedThrough.getTime()) {
        ev.validated = true;
        marked += 1;
      }
    }
    return marked;
  }

  async lookupSegmentsForWarning(geohashes: string[]): Promise<SegmentWarningCandidate[]> {
    const result: SegmentWarningCandidate[] = [];
    for (const gh of geohashes) {
      const seg = this.segmentsByGeohash.get(gh);
      if (!seg) continue;
      let bestEstimate: SegmentEstimateRow | null = null;
      for (const est of this.estimatesByKey.values()) {
        if (est.segmentId !== seg.id) continue;
        if (!bestEstimate) {
          bestEstimate = est;
          continue;
        }
        const curDead = bestEstimate.classification === 'estimated_dead_zone';
        const nextDead = est.classification === 'estimated_dead_zone';
        if (nextDead && (!curDead || est.confidence > bestEstimate.confidence)) {
          bestEstimate = est;
        }
      }
      result.push({
        segmentId: seg.id,
        geohash: seg.geohash,
        centerLat: seg.centerLat,
        centerLng: seg.centerLng,
        isConfirmed: seg.isConfirmed,
        distinctTripCount: seg.distinctTripCount,
        lastDropoutAt: seg.lastDropoutAt,
        estimateClassification: (bestEstimate?.classification as SegmentWarningCandidate['estimateClassification']) ?? null,
        estimateSource: bestEstimate?.source ?? null,
        estimateConfidence: bestEstimate?.confidence ?? null,
      });
    }
    return result;
  }
}

export interface TestServerHandle {
  baseUrl: string;
  userRepo: InMemoryUserRepository;
  tripRepo: InMemoryTripRepository;
  deadZoneRepo: InMemoryDeadZoneRepository;
  events: RealtimeEvent[];
  close: () => Promise<void>;
}

export async function startTestServer(
  overrides: {
    config?: Partial<AppConfig>;
    userRepo?: UserRepository;
    tripRepo?: TripRepository;
    deadZoneRepo?: DeadZoneRepository;
    withRealtime?: boolean;
  } = {},
): Promise<TestServerHandle> {
  const baseConfig = loadConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'test-only-signing-secret-32-chars-minimum',
    BCRYPT_ROUNDS: '4',
    AUTH_RATE_LIMIT_MAX: '100',
    AUTH_RATE_LIMIT_WINDOW_MS: '60000',
    LOCATION_MIN_INTERVAL_MS: '2000',
  });
  const config: AppConfig = { ...baseConfig, ...overrides.config };

  const defaultUserRepo =
    overrides.userRepo instanceof InMemoryUserRepository
      ? overrides.userRepo
      : new InMemoryUserRepository();
  const defaultTripRepo =
    overrides.tripRepo instanceof InMemoryTripRepository
      ? overrides.tripRepo
      : new InMemoryTripRepository(defaultUserRepo);
  const defaultDeadZoneRepo =
    overrides.deadZoneRepo instanceof InMemoryDeadZoneRepository
      ? overrides.deadZoneRepo
      : new InMemoryDeadZoneRepository();

  const userRepo = overrides.userRepo ?? defaultUserRepo;
  const tripRepo = overrides.tripRepo ?? defaultTripRepo;
  const deadZoneRepo = overrides.deadZoneRepo ?? defaultDeadZoneRepo;

  const events: RealtimeEvent[] = [];
  const deferredPublisher = createDeferredRealtimePublisher();
  const recordingPublisher: RealtimePublisher = {
    async publish(event: RealtimeEvent) {
      events.push(event);
    },
  };
  deferredPublisher.bind(recordingPublisher);

  const app = createApp({
    config,
    logger: silentLogger,
    userRepo,
    tripRepo,
    deadZoneRepo,
    realtimePublisher: deferredPublisher,
    apiOnly: true,
  });

  const server = http.createServer(app);
  let closeRealtime: (() => Promise<void>) | undefined;

  if (overrides.withRealtime) {
    const authService = createAuthService(userRepo, config);
    const realtime = attachRealtime(server, {
      config,
      logger: silentLogger,
      authService,
      userRepo,
      tripRepo,
      deadZoneRepo,
    });
    deferredPublisher.bind({
      async publish(event: RealtimeEvent) {
        events.push(event);
        await realtime.publisher.publish(event);
      },
    });
    closeRealtime = realtime.close;
  }

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    userRepo: defaultUserRepo,
    tripRepo: defaultTripRepo,
    deadZoneRepo: defaultDeadZoneRepo,
    events,
    close: async () => {
      if (closeRealtime) {
        await closeRealtime();
      }
      if (server.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        });
      }
    },
  };
}

export async function signupTestUser(
  baseUrl: string,
  email: string,
  password = 'Password123!',
  displayName?: string,
): Promise<{ token: string; user: { id: string; email: string; displayName: string } }> {
  const res = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, ...(displayName ? { displayName } : {}) }),
  });
  if (res.status !== 201) {
    throw new Error(`Expected 201 on test signup, got ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as {
    token: string;
    user: { id: string; email: string; displayName: string };
  };
}

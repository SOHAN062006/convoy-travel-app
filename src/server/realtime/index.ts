import { randomUUID } from 'node:crypto';
import type http from 'node:http';
import { Server, type Socket } from 'socket.io';
import type { DeadZoneRepository } from '../../db/queries/deadzone.ts';
import type { TripRepository } from '../../db/queries/trips.ts';
import type { UserRepository } from '../../db/queries/users.ts';
import { buildIceServers, type AppConfig } from '../config.ts';
import { extractAuthCookie } from '../cookies.ts';
import { buildSegmentCellFromPoint } from '../deadzone/geohash.ts';
import {
  LocationHistoryTracker,
  WarningCooldownTracker,
  estimateHeadingFromHistory,
  getUpcomingSegmentGeohashes,
} from '../deadzone/warningEngine.ts';
import type { Logger } from '../logger.ts';
import {
  authenticateBearerToken,
  type AuthContext,
  type FirebaseTokenVerifier,
} from '../middleware/auth.ts';
import type { AuthService } from '../services/authService.ts';
import {
  chatSendPayloadSchema,
  locationUpdatePayloadSchema,
  socketTripPayloadSchema,
  voicePttPayloadSchema,
  voiceSignalPayloadSchema,
} from '../validators.ts';
import {
  REALTIME_EVENTS,
  type AckResponse,
  type ChatMessagePayload,
  type DeadZoneWarningPayload,
  type LocationUpdatedPayload,
  type MemberLeftPayload,
  type MemberOfflinePayload,
  type MemberOnlinePayload,
  type MemberPresence,
  type TripEndedPayload,
  type TripSnapshotPayload,
  type VoiceJoinedPayload,
  type VoicePeerJoinedPayload,
  type VoicePeerLeftPayload,
  type VoicePeerPttPayload,
  type VoiceRoomStatusPayload,
  type VoiceSignalBroadcastPayload,
} from './events.ts';
import { LocationRateLimiter } from './rateLimiter.ts';
import { VoiceRoomManager } from './voiceRoomManager.ts';

export type RealtimeEventType =
  | 'trip:created'
  | 'trip:member_joined'
  | 'trip:member_left'
  | 'trip:ended';

export interface RealtimeEvent<TPayload = Record<string, unknown>> {
  type: RealtimeEventType;
  tripId: string;
  occurredAt: string;
  payload: TPayload;
}

/**
 * Canonical room/channel naming helper shared by HTTP services and Socket.IO
 * handlers so per-trip room isolation stays consistent everywhere.
 */
export function tripRoom(tripId: string): string {
  return `trip:${tripId}`;
}

export interface RealtimePublisher {
  publish(event: RealtimeEvent): Promise<void>;
}

export const noopRealtimePublisher: RealtimePublisher = {
  async publish(): Promise<void> {
    // No transport attached (e.g. REST-only unit tests).
  },
};

/**
 * Late-binding publisher wrapper so Express routes created before `http.createServer`
 * automatically publish into the attached Socket.IO server without circular imports.
 */
export interface DeferredRealtimePublisher extends RealtimePublisher {
  bind(target: RealtimePublisher): void;
}

export function createDeferredRealtimePublisher(): DeferredRealtimePublisher {
  let target: RealtimePublisher = noopRealtimePublisher;
  return {
    bind(next: RealtimePublisher) {
      target = next;
    },
    publish(event: RealtimeEvent) {
      return target.publish(event);
    },
  };
}

const GRACEFUL_DISCONNECT_REASONS = new Set([
  'client namespace disconnect',
  'server namespace disconnect',
  'server shutting down',
  'forced server close',
]);

export function isAbruptDisconnectReason(reason: string): boolean {
  return !GRACEFUL_DISCONNECT_REASONS.has(reason);
}

interface SocketData {
  auth: AuthContext;
  tripIds: Set<string>;
  gracefulDisconnect: boolean;
  gracefulTripIds: Set<string>;
}

export interface AttachRealtimeOptions {
  config: AppConfig;
  logger: Logger;
  authService: AuthService;
  userRepo: UserRepository;
  tripRepo: TripRepository;
  deadZoneRepo?: DeadZoneRepository;
  verifyFirebaseToken?: FirebaseTokenVerifier;
  path?: string;
  /**
   * HORIZONTAL SCALING HOOK (Redis Pub/Sub — not enabled yet):
   * When moving to multiple server instances, pass a Socket.IO adapter factory
   * built from `@socket.io/redis-adapter`:
   *
   *   import { createAdapter } from '@socket.io/redis-adapter';
   *   import { createClient } from 'redis';
   *   const pubClient = createClient({ url: process.env.REDIS_URL });
   *   const subClient = pubClient.duplicate();
   *   await Promise.all([pubClient.connect(), subClient.connect()]);
   *   attachRealtime(httpServer, {
   *     ...,
   *     adapter: createAdapter(pubClient, subClient),
   *   });
   *
   * Because all broadcasts use `socket.to(tripRoom(tripId))`, all presence checks
   * use `io.in(room).fetchSockets()`, and last-known locations live in PostgreSQL,
   * no event handler code needs to be rewritten when scaling horizontally.
   * For multi-instance voice rooms, also back `VoiceRoomManager` with Redis Hashes.
   */
  adapter?: Parameters<Server['adapter']>[0];
}

export interface RealtimeHandle {
  io: Server;
  voiceManager: VoiceRoomManager;
  publisher: RealtimePublisher;
  close: () => Promise<void>;
}

function extractHandshakeToken(socket: Socket): string | null {
  const authToken = socket.handshake.auth?.['token'];
  if (typeof authToken === 'string' && authToken.trim()) {
    return authToken.replace(/^Bearer\s+/i, '').trim();
  }

  const header = socket.handshake.headers['authorization'];
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    const token = header.slice('Bearer '.length).trim();
    if (token) {
      return token;
    }
  }

  // Stage 2 WebSocket cookie carryover: read httpOnly cookie automatically when sent by browser.
  return extractAuthCookie(socket.handshake.headers['cookie']);
}

function safeAck<T>(ack: unknown, response: AckResponse<T>): void {
  if (typeof ack === 'function') {
    ack(response);
  }
}

/**
 * Attaches the Socket.IO real-time location-sharing and WebRTC voice-signaling
 * layer onto the existing Node.js `http.Server` (same port as Express).
 */
export function attachRealtime(
  httpServer: http.Server,
  options: AttachRealtimeOptions,
): RealtimeHandle {
  const {
    config,
    logger,
    authService,
    userRepo,
    tripRepo,
    deadZoneRepo,
    verifyFirebaseToken,
  } = options;

  const { iceServers, turnConfigured } = buildIceServers(config);
  if (!turnConfigured && config.nodeEnv !== 'test') {
    logger.warn('turn_server_not_configured', {
      message:
        'TURN_URLS/TURN_USERNAME/TURN_CREDENTIAL are not set; WebRTC voice uses STUN only. Configure a real TURN server (e.g. coturn or a hosted provider) before real-world cross-network use.',
    });
  }

  const io = new Server(httpServer, {
    path: options.path ?? '/socket.io',
    cors:
      config.allowedOrigins.length > 0
        ? {
            origin: config.allowedOrigins,
            methods: ['GET', 'POST'],
            credentials: true,
          }
        : undefined,
    // Keep connections resilient across flaky mobile / rural dead-zone handoffs.
    pingInterval: 20_000,
    pingTimeout: 20_000,
    maxHttpBufferSize: 128 * 1024, // Allows WebRTC SDP offers/answers while bounding abuse.
  });

  if (options.adapter) {
    io.adapter(options.adapter);
  }

  const rateLimiter = new LocationRateLimiter(config.locationMinIntervalMs);
  const chatRateLimiter = new LocationRateLimiter(350);
  const voiceManager = new VoiceRoomManager(config.voiceMaxParticipants);
  const locationHistory = new LocationHistoryTracker(5);
  const warningCooldowns = new WarningCooldownTracker(config.deadZoneWarningCooldownMs);

  // Periodically prune stale cooldown entries so memory stays bounded.
  const pruneInterval = setInterval(() => {
    rateLimiter.prune(Math.max(config.locationMinIntervalMs * 10, 60_000));
    chatRateLimiter.prune(60_000);
    warningCooldowns.prune();
  }, 60_000);
  pruneInterval.unref();

  // Handshake authentication — reuses Stage 1 JWT / Firebase token verification.
  io.use(async (socket, next) => {
    const token = extractHandshakeToken(socket);
    if (!token) {
      next(new Error('UNAUTHORIZED: Missing authentication token.'));
      return;
    }

    try {
      const auth = await authenticateBearerToken(
        token,
        authService,
        userRepo,
        verifyFirebaseToken,
      );
      const data = socket.data as SocketData;
      data.auth = auth;
      data.tripIds = new Set<string>();
      data.gracefulDisconnect = false;
      data.gracefulTripIds = new Set<string>();
      next();
    } catch {
      next(new Error('UNAUTHORIZED: Invalid or expired authentication token.'));
    }
  });

  function emitToVoicePeers(
    tripId: string,
    event: string,
    payload: unknown,
    excludeUserId?: string,
  ): void {
    const targetSocketIds = voiceManager.getParticipantSocketIds(tripId, excludeUserId);
    for (const sid of targetSocketIds) {
      io.to(sid).emit(event, payload);
    }
  }

  function buildVoiceRoomStatus(tripId: string): VoiceRoomStatusPayload {
    const status = voiceManager.getRoomStatus(tripId);
    return {
      tripId,
      currentCount: status.currentCount,
      limit: status.limit,
      participantUserIds: status.participantUserIds,
    };
  }

  function emitVoiceRoomStatus(tripId: string): void {
    io.to(tripRoom(tripId)).emit(REALTIME_EVENTS.VOICE_ROOM_STATUS, buildVoiceRoomStatus(tripId));
  }

  async function hasOtherActiveSocketInRoom(
    room: string,
    userId: string,
    excludeSocketId: string,
  ): Promise<boolean> {
    const sockets = await io.in(room).fetchSockets();
    return sockets.some((s) => {
      const data = s.data as Partial<SocketData>;
      return s.id !== excludeSocketId && data.auth?.userId === userId;
    });
  }

  async function buildTripSnapshot(tripId: string): Promise<TripSnapshotPayload> {
    const room = tripRoom(tripId);
    const [members, activeSockets] = await Promise.all([
      tripRepo.getTripMemberLocations(tripId),
      io.in(room).fetchSockets(),
    ]);

    const onlineUserIds = new Set<string>();
    for (const s of activeSockets) {
      const data = s.data as Partial<SocketData>;
      if (data.auth?.userId) {
        onlineUserIds.add(data.auth.userId);
      }
    }

    const roster: MemberPresence[] = members.map((m) => {
      const hasLocation =
        m.lastLat !== null && m.lastLng !== null && m.lastLocationAt !== null;
      const fallbackSeenAt = m.lastSeenAt ?? m.lastLocationAt;

      return {
        userId: m.userId,
        displayName: m.displayName,
        role: m.role,
        status: onlineUserIds.has(m.userId) ? 'online' : 'offline',
        location: hasLocation
          ? {
              lat: m.lastLat!,
              lng: m.lastLng!,
              timestamp: m.lastLocationAt!.toISOString(),
            }
          : null,
        lastSeenAt: fallbackSeenAt ? fallbackSeenAt.toISOString() : null,
      };
    });

    return { tripId, members: roster };
  }

  async function markOfflineIfLastSocket(
    socket: Socket,
    tripId: string,
  ): Promise<void> {
    const data = socket.data as SocketData;
    const room = tripRoom(tripId);

    const stillConnected = await hasOtherActiveSocketInRoom(
      room,
      data.auth.userId,
      socket.id,
    );
    if (stillConnected) {
      return;
    }

    const seenAt = new Date();
    await tripRepo.touchMemberLastSeen(tripId, data.auth.userId, seenAt);

    const offlinePayload: MemberOfflinePayload = {
      tripId,
      userId: data.auth.userId,
      displayName: data.auth.displayName,
      lastSeenAt: seenAt.toISOString(),
      status: 'offline',
    };
    io.to(room).emit(REALTIME_EVENTS.MEMBER_OFFLINE, offlinePayload);
  }

  io.on('connection', (socket) => {
    const data = socket.data as SocketData;
    logger.info('ws_connected', {
      socketId: socket.id,
      userId: data.auth.userId,
    });

    socket.on(REALTIME_EVENTS.TRIP_JOIN, async (rawPayload: unknown, ack?: unknown) => {
      try {
        const parsed = socketTripPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: parsed.error.issues[0]?.message ?? 'Invalid tripId.',
            },
          });
          return;
        }

        const { tripId } = parsed.data;
        const membership = await tripRepo.isUserMemberOfActiveTrip(tripId, data.auth.userId);
        if (!membership) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'You are not a member of this active trip.',
            },
          });
          return;
        }

        const room = tripRoom(tripId);
        const alreadyInRoom = data.tripIds.has(tripId);

        await socket.join(room);
        data.tripIds.add(tripId);

        const now = new Date();
        await tripRepo.touchMemberLastSeen(tripId, data.auth.userId, now);

        const snapshot = await buildTripSnapshot(tripId);
        socket.emit(REALTIME_EVENTS.TRIP_SNAPSHOT, snapshot);
        socket.emit(REALTIME_EVENTS.VOICE_ROOM_STATUS, buildVoiceRoomStatus(tripId));

        if (!alreadyInRoom) {
          const onlinePayload: MemberOnlinePayload = {
            tripId,
            userId: data.auth.userId,
            displayName: membership.displayName,
            timestamp: now.toISOString(),
            status: 'online',
          };
          socket.to(room).emit(REALTIME_EVENTS.MEMBER_ONLINE, onlinePayload);
        }

        safeAck(ack, { ok: true, ...snapshot });
      } catch (error) {
        logger.error('ws_trip_join_failed', {
          socketId: socket.id,
          userId: data.auth.userId,
          error,
        });
        safeAck(ack, {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Failed to join trip room.',
          },
        });
      }
    });

    socket.on(REALTIME_EVENTS.TRIP_LEAVE_ROOM, async (rawPayload: unknown, ack?: unknown) => {
      try {
        const parsed = socketTripPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: parsed.error.issues[0]?.message ?? 'Invalid tripId.',
            },
          });
          return;
        }

        const { tripId } = parsed.data;
        if (!data.tripIds.has(tripId)) {
          safeAck(ack, { ok: true });
          return;
        }

        const voiceLeave = voiceManager.leave(tripId, data.auth.userId, socket.id);
        if (voiceLeave.removed) {
          const leftPayload: VoicePeerLeftPayload = {
            tripId,
            userId: data.auth.userId,
            reason: 'left',
          };
          emitToVoicePeers(tripId, REALTIME_EVENTS.VOICE_PEER_LEFT, leftPayload);
          emitVoiceRoomStatus(tripId);
        }

        const room = tripRoom(tripId);
        data.tripIds.delete(tripId);
        locationHistory.clearKey(`${data.auth.userId}:${tripId}`);
        await socket.leave(room);
        await markOfflineIfLastSocket(socket, tripId);

        safeAck(ack, { ok: true });
      } catch (error) {
        logger.error('ws_trip_leave_room_failed', {
          socketId: socket.id,
          userId: data.auth.userId,
          error,
        });
        safeAck(ack, {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Failed to leave trip room.',
          },
        });
      }
    });

    socket.on(REALTIME_EVENTS.LOCATION_UPDATE, async (rawPayload: unknown, ack?: unknown) => {
      try {
        const parsed = locationUpdatePayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: parsed.error.issues[0]?.message ?? 'Invalid location update.',
            },
          });
          return;
        }

        const { tripId, lat, lng, timestamp } = parsed.data;

        if (!data.tripIds.has(tripId)) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Join the trip room before sending location updates.',
            },
          });
          return;
        }

        const rateKey = `${data.auth.userId}:${tripId}`;
        const rateResult = rateLimiter.check(rateKey);
        if (!rateResult.allowed) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'RATE_LIMITED',
              message: 'Location updates are rate-limited. Slow down and retry.',
              retryAfterMs: rateResult.retryAfterMs,
            },
          });
          return;
        }

        const updated = await tripRepo.updateMemberLocation(tripId, data.auth.userId, {
          lat,
          lng,
          timestamp,
        });

        if (!updated) {
          // User was removed from the trip concurrently (e.g. via REST /leave).
          const voiceLeave = voiceManager.leave(tripId, data.auth.userId, socket.id);
          if (voiceLeave.removed) {
            emitToVoicePeers(tripId, REALTIME_EVENTS.VOICE_PEER_LEFT, {
              tripId,
              userId: data.auth.userId,
              reason: 'left_trip',
            } satisfies VoicePeerLeftPayload);
            emitVoiceRoomStatus(tripId);
          }
          data.tripIds.delete(tripId);
          await socket.leave(tripRoom(tripId));
          safeAck(ack, {
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'You are no longer a member of this trip.',
            },
          });
          return;
        }

        const broadcast: LocationUpdatedPayload = {
          tripId,
          userId: data.auth.userId,
          displayName: data.auth.displayName,
          lat,
          lng,
          timestamp: timestamp.toISOString(),
          status: 'online',
        };

        // Strictly scoped to this trip's room; never broadcast globally.
        socket.to(tripRoom(tripId)).emit(REALTIME_EVENTS.LOCATION_UPDATED, broadcast);
        safeAck(ack, { ok: true, timestamp: broadcast.timestamp });

        // Stage 5: Estimate heading from recent pings and project ahead for dead-zone warnings.
        // Wrapped in try/catch so a warning lookup error never disrupts live location sharing.
        if (deadZoneRepo) {
          try {
            const history = locationHistory.record(rateKey, { lat, lng, timestamp });
            const heading = estimateHeadingFromHistory(history);
            if (heading !== null) {
              const upcoming = getUpcomingSegmentGeohashes(
                { lat, lng },
                heading,
                config.deadZoneWarningLookaheadMeters,
                config.segmentGeohashPrecision,
              );
              if (upcoming.length > 0) {
                const distanceByGeohash = new Map(upcoming.map((u) => [u.geohash, u.distanceMeters]));
                const candidates = await deadZoneRepo.lookupSegmentsForWarning(
                  upcoming.map((u) => u.geohash),
                );
                const actionable = candidates
                  .filter(
                    (c) =>
                      c.isConfirmed ||
                      (config.deadZoneIncludeEstimatedWarnings &&
                        c.estimateClassification === 'estimated_dead_zone'),
                  )
                  .sort((a, b) => {
                    // Prefer confirmed dead zones over heuristic estimates, then nearest segment first.
                    if (a.isConfirmed !== b.isConfirmed) {
                      return a.isConfirmed ? -1 : 1;
                    }
                    return (
                      (distanceByGeohash.get(a.geohash) ?? Number.MAX_SAFE_INTEGER) -
                      (distanceByGeohash.get(b.geohash) ?? Number.MAX_SAFE_INTEGER)
                    );
                  });

                for (const match of actionable) {
                  const cooldownKey = `${tripId}:${data.auth.userId}:${match.geohash}`;
                  if (!warningCooldowns.shouldWarn(cooldownKey)) {
                    continue;
                  }
                  const warning: DeadZoneWarningPayload = {
                    tripId,
                    userId: data.auth.userId,
                    displayName: data.auth.displayName,
                    geohash: match.geohash,
                    segmentId: match.segmentId,
                    status: match.isConfirmed ? 'confirmed_dead_zone' : 'estimated_dead_zone',
                    isConfirmed: match.isConfirmed,
                    distanceMeters: distanceByGeohash.get(match.geohash) ?? 0,
                    headingDegrees: heading,
                    distinctTripCount: match.distinctTripCount,
                    lastDropoutAt: match.lastDropoutAt ? match.lastDropoutAt.toISOString() : null,
                    estimateSource: match.estimateSource,
                    estimateConfidence: match.estimateConfidence,
                    center: { lat: match.centerLat, lng: match.centerLng },
                    occurredAt: new Date().toISOString(),
                  };
                  io.to(tripRoom(tripId)).emit(REALTIME_EVENTS.DEADZONE_WARNING, warning);
                  break;
                }
              }
            }
          } catch (warningError) {
            logger.warn('ws_deadzone_warning_check_failed', {
              socketId: socket.id,
              userId: data.auth.userId,
              tripId,
              error: warningError,
            });
          }
        }
      } catch (error) {
        logger.error('ws_location_update_failed', {
          socketId: socket.id,
          userId: data.auth.userId,
          error,
        });
        safeAck(ack, {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Failed to process location update.',
          },
        });
      }
    });

    // --- Stage 3: WebRTC Walkie-Talkie Voice Signaling ---

    socket.on(REALTIME_EVENTS.VOICE_JOIN, async (rawPayload: unknown, ack?: unknown) => {
      try {
        const parsed = socketTripPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: parsed.error.issues[0]?.message ?? 'Invalid tripId.',
            },
          });
          return;
        }

        const { tripId } = parsed.data;
        // Always confirm active membership in PostgreSQL before allowing voice signaling.
        const membership = await tripRepo.isUserMemberOfActiveTrip(tripId, data.auth.userId);
        if (!membership) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'You must be an active member of this trip to join voice.',
            },
          });
          return;
        }

        // Reuse the existing trip:<tripId> Socket.IO room for signaling & presence.
        const room = tripRoom(tripId);
        if (!data.tripIds.has(tripId)) {
          await socket.join(room);
          data.tripIds.add(tripId);
        }

        const result = voiceManager.join(tripId, {
          userId: data.auth.userId,
          displayName: membership.displayName,
          socketId: socket.id,
        });

        if (!result.ok) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'VOICE_FULL',
              message: `Voice chat for this trip is full (${result.currentCount}/${result.limit} participants).`,
              limit: result.limit,
              currentCount: result.currentCount,
            },
          });
          return;
        }

        // If this user replaced an older socket (e.g. fast reconnect), tear down the stale peer.
        if (result.replacedSocketId) {
          const replacedPayload: VoicePeerLeftPayload = {
            tripId,
            userId: data.auth.userId,
            reason: 'replaced',
          };
          io.to(result.replacedSocketId).emit(REALTIME_EVENTS.VOICE_PEER_LEFT, replacedPayload);
          emitToVoicePeers(
            tripId,
            REALTIME_EVENTS.VOICE_PEER_LEFT,
            replacedPayload,
            data.auth.userId,
          );
        }

        if (!result.alreadySameSocket) {
          const joinedPayload: VoicePeerJoinedPayload = {
            tripId,
            userId: result.participant.userId,
            displayName: result.participant.displayName,
            joinedAt: result.participant.joinedAt,
            talking: false,
          };
          emitToVoicePeers(
            tripId,
            REALTIME_EVENTS.VOICE_PEER_JOINED,
            joinedPayload,
            data.auth.userId,
          );
          emitVoiceRoomStatus(tripId);
        }

        const response: VoiceJoinedPayload = {
          tripId,
          peers: result.existingPeers,
          iceServers,
          turnConfigured,
          currentCount: result.currentCount,
          limit: result.limit,
        };
        safeAck(ack, { ok: true, ...response });
      } catch (error) {
        logger.error('ws_voice_join_failed', {
          socketId: socket.id,
          userId: data.auth.userId,
          error,
        });
        safeAck(ack, {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Failed to join voice chat.',
          },
        });
      }
    });

    socket.on(REALTIME_EVENTS.VOICE_LEAVE, async (rawPayload: unknown, ack?: unknown) => {
      try {
        const parsed = socketTripPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: parsed.error.issues[0]?.message ?? 'Invalid tripId.',
            },
          });
          return;
        }

        const { tripId } = parsed.data;
        const result = voiceManager.leave(tripId, data.auth.userId, socket.id);
        if (result.removed) {
          const leftPayload: VoicePeerLeftPayload = {
            tripId,
            userId: data.auth.userId,
            reason: 'left',
          };
          emitToVoicePeers(tripId, REALTIME_EVENTS.VOICE_PEER_LEFT, leftPayload);
          emitVoiceRoomStatus(tripId);
        }

        safeAck(ack, { ok: true });
      } catch (error) {
        logger.error('ws_voice_leave_failed', {
          socketId: socket.id,
          userId: data.auth.userId,
          error,
        });
        safeAck(ack, {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Failed to leave voice chat.',
          },
        });
      }
    });

    socket.on(REALTIME_EVENTS.VOICE_SIGNAL, async (rawPayload: unknown, ack?: unknown) => {
      try {
        const parsed = voiceSignalPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: parsed.error.issues[0]?.message ?? 'Invalid signaling payload.',
            },
          });
          return;
        }

        const { tripId, targetUserId, signal } = parsed.data;

        if (targetUserId === data.auth.userId) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Cannot send signaling data to yourself.',
            },
          });
          return;
        }

        // Strict room & active voice membership checks prevent cross-trip signaling leaks.
        if (
          !data.tripIds.has(tripId) ||
          !voiceManager.isInVoice(tripId, data.auth.userId, socket.id)
        ) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Join voice for this trip before exchanging signaling data.',
            },
          });
          return;
        }

        const targetSocketId = voiceManager.getSocketIdForPeer(tripId, targetUserId);
        if (!targetSocketId) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Target peer is not in voice chat for this trip.',
            },
          });
          return;
        }

        const outbound: VoiceSignalBroadcastPayload = {
          tripId,
          fromUserId: data.auth.userId,
          fromDisplayName: data.auth.displayName,
          signal,
        };
        // Point-to-point relay ONLY to the verified target peer inside the same trip.
        io.to(targetSocketId).emit(REALTIME_EVENTS.VOICE_SIGNAL, outbound);
        safeAck(ack, { ok: true });
      } catch (error) {
        logger.error('ws_voice_signal_failed', {
          socketId: socket.id,
          userId: data.auth.userId,
          error,
        });
        safeAck(ack, {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Failed to relay WebRTC signal.',
          },
        });
      }
    });

    socket.on(REALTIME_EVENTS.VOICE_PTT, (rawPayload: unknown, ack?: unknown) => {
      try {
        const parsed = voicePttPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: parsed.error.issues[0]?.message ?? 'Invalid push-to-talk payload.',
            },
          });
          return;
        }

        const { tripId, talking } = parsed.data;
        const result = voiceManager.setTalking(tripId, data.auth.userId, socket.id, talking);
        if (!result.ok) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Join voice for this trip before toggling push-to-talk.',
            },
          });
          return;
        }

        if (result.changed) {
          const pttPayload: VoicePeerPttPayload = {
            tripId,
            userId: data.auth.userId,
            talking,
          };
          emitToVoicePeers(tripId, REALTIME_EVENTS.VOICE_PEER_PTT, pttPayload, data.auth.userId);
        }

        safeAck(ack, { ok: true });
      } catch (error) {
        logger.error('ws_voice_ptt_failed', {
          socketId: socket.id,
          userId: data.auth.userId,
          error,
        });
        safeAck(ack, {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Failed to update push-to-talk state.',
          },
        });
      }
    });

    // --- Frontend Stage 3: Trip-Scoped Text Chat (Uncapped, works even if voice is full) ---

    socket.on(REALTIME_EVENTS.CHAT_SEND, async (rawPayload: unknown, ack?: unknown) => {
      try {
        const parsed = chatSendPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: parsed.error.issues[0]?.message ?? 'Invalid chat message.',
            },
          });
          return;
        }

        const { tripId, text, clientMessageId } = parsed.data;
        if (!data.tripIds.has(tripId)) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Join the trip room before sending chat messages.',
            },
          });
          return;
        }

        const rateResult = chatRateLimiter.check(`${data.auth.userId}:${tripId}`);
        if (!rateResult.allowed) {
          safeAck(ack, {
            ok: false,
            error: {
              code: 'RATE_LIMITED',
              message: 'Sending messages too quickly. Please wait a moment.',
              retryAfterMs: rateResult.retryAfterMs,
            },
          });
          return;
        }

        const message: ChatMessagePayload = {
          id: clientMessageId || randomUUID(),
          tripId,
          userId: data.auth.userId,
          displayName: data.auth.displayName,
          text,
          createdAt: new Date().toISOString(),
        };

        // Strictly scoped to this trip's Socket.IO room; broadcast to all members including sender.
        io.to(tripRoom(tripId)).emit(REALTIME_EVENTS.CHAT_MESSAGE, message);
        safeAck(ack, { ok: true, message });
      } catch (error) {
        logger.error('ws_chat_send_failed', {
          socketId: socket.id,
          userId: data.auth.userId,
          error,
        });
        safeAck(ack, {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Failed to send chat message.',
          },
        });
      }
    });

    socket.on(
      REALTIME_EVENTS.TRIP_GRACEFUL_DISCONNECT,
      (rawPayload: unknown, ack?: unknown) => {
        if (
          rawPayload &&
          typeof rawPayload === 'object' &&
          'tripId' in rawPayload &&
          typeof (rawPayload as { tripId?: unknown }).tripId === 'string'
        ) {
          const parsed = socketTripPayloadSchema.safeParse(rawPayload);
          if (parsed.success) {
            data.gracefulTripIds.add(parsed.data.tripId);
          }
        } else {
          data.gracefulDisconnect = true;
        }
        safeAck(ack, { ok: true });
      },
    );

    socket.on('disconnect', async (reason) => {
      // Immediately clear all voice slots owned by this socket so crashed clients
      // never leave ghost peers occupying the 6-person voice cap.
      const voiceLeaves = voiceManager.leaveAllForSocket(socket.id);
      for (const vl of voiceLeaves) {
        if (vl.removed) {
          const leftPayload: VoicePeerLeftPayload = {
            tripId: vl.tripId,
            userId: vl.userId,
            reason: 'disconnected',
          };
          emitToVoicePeers(vl.tripId, REALTIME_EVENTS.VOICE_PEER_LEFT, leftPayload);
          emitVoiceRoomStatus(vl.tripId);
        }
      }

      const joinedTrips = Array.from(data.tripIds);
      data.tripIds.clear();

      const abruptReason = isAbruptDisconnectReason(reason);

      for (const tripId of joinedTrips) {
        locationHistory.clearKey(`${data.auth.userId}:${tripId}`);
        const gracefullyLeft =
          data.gracefulDisconnect || data.gracefulTripIds.has(tripId);

        // Stage 4: Log raw candidate dead-zone dropout ONLY on abrupt disconnects
        // (never on explicit leaves, normal app closes, or server shutdowns).
        if (deadZoneRepo && abruptReason && !gracefullyLeft) {
          try {
            const lastLoc = await tripRepo.getMemberLastLocation(tripId, data.auth.userId);
            if (lastLoc) {
              const cell = buildSegmentCellFromPoint(
                lastLoc.lat,
                lastLoc.lng,
                config.segmentGeohashPrecision,
              );
              const segment = await deadZoneRepo.upsertSegment(cell);
              await deadZoneRepo.logCandidateDropout({
                segmentId: segment.id,
                geohash: cell.geohash,
                tripId,
                userId: data.auth.userId,
                lat: lastLoc.lat,
                lng: lastLoc.lng,
                lastLocationAt: lastLoc.timestamp,
                disconnectReason: reason,
              });
            }
          } catch (error) {
            logger.error('ws_candidate_dropout_log_failed', {
              socketId: socket.id,
              userId: data.auth.userId,
              tripId,
              reason,
              error,
            });
          }
        }

        try {
          await markOfflineIfLastSocket(socket, tripId);
        } catch (error) {
          logger.error('ws_disconnect_presence_update_failed', {
            socketId: socket.id,
            userId: data.auth.userId,
            tripId,
            error,
          });
        }
      }

      data.gracefulTripIds.clear();
      logger.info('ws_disconnected', {
        socketId: socket.id,
        userId: data.auth.userId,
        reason,
      });
    });

    socket.on('error', (err) => {
      logger.warn('ws_socket_error', {
        socketId: socket.id,
        userId: data.auth.userId,
        error: err,
      });
    });
  });

  // Bridge Stage 1 HTTP mutations (leave/end trip) into live Socket.IO rooms & voice state.
  const publisher: RealtimePublisher = {
    async publish(event: RealtimeEvent): Promise<void> {
      const room = tripRoom(event.tripId);

      if (event.type === 'trip:member_left') {
        const userId = String(event.payload['userId'] ?? '');
        const newOwnerId = (event.payload['newOwnerId'] as string | null) ?? null;

        const voiceLeave = voiceManager.leave(event.tripId, userId);
        if (voiceLeave.removed) {
          const voiceLeftPayload: VoicePeerLeftPayload = {
            tripId: event.tripId,
            userId,
            reason: 'left_trip',
          };
          emitToVoicePeers(event.tripId, REALTIME_EVENTS.VOICE_PEER_LEFT, voiceLeftPayload);
          emitVoiceRoomStatus(event.tripId);
        }

        const leftPayload: MemberLeftPayload = {
          tripId: event.tripId,
          userId,
          newOwnerId,
        };
        io.to(room).emit(REALTIME_EVENTS.MEMBER_LEFT, leftPayload);

        // Immediately evict the departing user's sockets from this room so they
        // stop receiving location updates and cannot emit further ones.
        const sockets = await io.in(room).fetchSockets();
        for (const s of sockets) {
          const sData = s.data as Partial<SocketData>;
          if (sData.auth?.userId === userId) {
            sData.tripIds?.delete(event.tripId);
            s.leave(room);
          }
        }
        rateLimiter.clearKey(`${userId}:${event.tripId}`);
        locationHistory.clearKey(`${userId}:${event.tripId}`);
        warningCooldowns.clearPrefix(`${event.tripId}:${userId}:`);
        return;
      }

      if (event.type === 'trip:ended') {
        const removedVoice = voiceManager.leaveAllForTrip(event.tripId);
        for (const p of removedVoice) {
          io.to(p.socketId).emit(REALTIME_EVENTS.VOICE_PEER_LEFT, {
            tripId: event.tripId,
            userId: p.userId,
            reason: 'trip_ended',
          } satisfies VoicePeerLeftPayload);
        }
        if (removedVoice.length > 0) {
          emitVoiceRoomStatus(event.tripId);
        }

        const endedPayload: TripEndedPayload = { tripId: event.tripId };
        io.to(room).emit(REALTIME_EVENTS.TRIP_ENDED, endedPayload);

        const sockets = await io.in(room).fetchSockets();
        for (const s of sockets) {
          const sData = s.data as Partial<SocketData>;
          sData.tripIds?.delete(event.tripId);
          s.leave(room);
        }
        locationHistory.clearForTrip(event.tripId);
        warningCooldowns.clearPrefix(`${event.tripId}:`);
      }
    },
  };

  return {
    io,
    voiceManager,
    publisher,
    close: async () => {
      clearInterval(pruneInterval);
      await new Promise<void>((resolve) => {
        io.close(() => resolve());
      });
    },
  };
}

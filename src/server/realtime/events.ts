import type { TripRole } from '../../db/schema.ts';
import type { IceServerConfig } from '../config.ts';
import type { VoiceSignalData } from '../validators.ts';
import type { VoiceLeaveReason, VoicePeerView } from './voiceRoomManager.ts';

export type MemberPresenceStatus = 'online' | 'offline';

export interface MemberLocation {
  lat: number;
  lng: number;
  timestamp: string;
}

export interface MemberPresence {
  userId: string;
  displayName: string;
  role: TripRole;
  status: MemberPresenceStatus;
  location: MemberLocation | null;
  lastSeenAt: string | null;
}

export interface TripSnapshotPayload {
  tripId: string;
  members: MemberPresence[];
}

export interface LocationUpdatedPayload {
  tripId: string;
  userId: string;
  displayName: string;
  lat: number;
  lng: number;
  timestamp: string;
  status: 'online';
}

export interface MemberOnlinePayload {
  tripId: string;
  userId: string;
  displayName: string;
  timestamp: string;
  status: 'online';
}

export interface MemberOfflinePayload {
  tripId: string;
  userId: string;
  displayName: string;
  lastSeenAt: string;
  status: 'offline';
}

export interface MemberLeftPayload {
  tripId: string;
  userId: string;
  newOwnerId: string | null;
}

export interface TripEndedPayload {
  tripId: string;
}

export interface VoiceJoinedPayload {
  tripId: string;
  peers: VoicePeerView[];
  iceServers: IceServerConfig[];
  turnConfigured: boolean;
  currentCount: number;
  limit: number;
}

export interface VoicePeerJoinedPayload {
  tripId: string;
  userId: string;
  displayName: string;
  joinedAt: string;
  talking: boolean;
}

export interface VoicePeerLeftPayload {
  tripId: string;
  userId: string;
  reason: VoiceLeaveReason;
}

export interface VoiceSignalBroadcastPayload {
  tripId: string;
  fromUserId: string;
  fromDisplayName: string;
  signal: VoiceSignalData;
}

export interface VoicePeerPttPayload {
  tripId: string;
  userId: string;
  talking: boolean;
}

export interface VoiceRoomStatusPayload {
  tripId: string;
  currentCount: number;
  limit: number;
  participantUserIds: string[];
}

export interface ChatMessagePayload {
  id: string;
  tripId: string;
  userId: string;
  displayName: string;
  text: string;
  createdAt: string;
}

export interface DeadZoneWarningPayload {
  tripId: string;
  userId: string;
  displayName: string;
  geohash: string;
  segmentId: string;
  status: 'confirmed_dead_zone' | 'estimated_dead_zone';
  isConfirmed: boolean;
  distanceMeters: number;
  headingDegrees: number;
  distinctTripCount: number;
  lastDropoutAt: string | null;
  estimateSource: string | null;
  estimateConfidence: number | null;
  center: { lat: number; lng: number };
  occurredAt: string;
}

export interface AckError {
  code: 'VALIDATION_ERROR' | 'FORBIDDEN' | 'RATE_LIMITED' | 'VOICE_FULL' | 'INTERNAL_ERROR';
  message: string;
  retryAfterMs?: number;
  limit?: number;
  currentCount?: number;
}

export type AckResponse<T = Record<string, never>> =
  | ({ ok: true } & T)
  | { ok: false; error: AckError };

export const REALTIME_EVENTS = {
  // Client -> Server (Location / Presence)
  TRIP_JOIN: 'trip:join',
  TRIP_LEAVE_ROOM: 'trip:leave_room',
  TRIP_GRACEFUL_DISCONNECT: 'trip:graceful_disconnect',
  LOCATION_UPDATE: 'location:update',

  // Server -> Client (Location / Presence)
  TRIP_SNAPSHOT: 'trip:snapshot',
  LOCATION_UPDATED: 'location:updated',
  MEMBER_ONLINE: 'member:online',
  MEMBER_OFFLINE: 'member:offline',
  MEMBER_LEFT: 'member:left',
  TRIP_ENDED: 'trip:ended',

  // Client -> Server (Stage 3 WebRTC Voice Signaling)
  VOICE_JOIN: 'voice:join',
  VOICE_LEAVE: 'voice:leave',
  VOICE_SIGNAL: 'voice:signal',
  VOICE_PTT: 'voice:ptt',

  // Server -> Client (Stage 3 WebRTC Voice Signaling)
  VOICE_PEER_JOINED: 'voice:peer_joined',
  VOICE_PEER_LEFT: 'voice:peer_left',
  VOICE_PEER_PTT: 'voice:peer_ptt',
  VOICE_ROOM_STATUS: 'voice:room_status',

  // Bidirectional (Frontend Stage 3 Trip-Scoped Text Chat)
  CHAT_SEND: 'chat:send',
  CHAT_MESSAGE: 'chat:message',

  // Server -> Client (Stage 5 Live Dead-Zone Warnings)
  DEADZONE_WARNING: 'deadzone:warning',
} as const;

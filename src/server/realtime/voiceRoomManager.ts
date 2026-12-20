export interface VoiceParticipant {
  userId: string;
  displayName: string;
  socketId: string;
  joinedAt: string;
  talking: boolean;
}

export interface VoicePeerView {
  userId: string;
  displayName: string;
  joinedAt: string;
  talking: boolean;
}

export type VoiceLeaveReason =
  | 'left'
  | 'disconnected'
  | 'left_trip'
  | 'trip_ended'
  | 'replaced';

export type VoiceJoinResult =
  | {
      ok: true;
      participant: VoiceParticipant;
      existingPeers: VoicePeerView[];
      currentCount: number;
      limit: number;
      replacedSocketId: string | null;
      alreadySameSocket: boolean;
    }
  | {
      ok: false;
      code: 'VOICE_FULL';
      currentCount: number;
      limit: number;
    };

export interface VoiceLeaveResult {
  tripId: string;
  userId: string;
  removed: boolean;
  participant: VoiceParticipant | null;
}

function toPeerView(p: VoiceParticipant): VoicePeerView {
  return {
    userId: p.userId,
    displayName: p.displayName,
    joinedAt: p.joinedAt,
    talking: p.talking,
  };
}

/**
 * Manages active ephemeral WebRTC voice participants per trip.
 *
 * Scope & Cap:
 * - The participant cap (default 6) applies strictly to live voice chat mesh
 *   connections. Trip membership, location sharing, and future text chat are
 *   completely uncapped.
 *
 * Multi-instance note:
 * - In Stage 3 (single process), voice slots live in memory. When scaling to
 *   multiple replicas alongside `@socket.io/redis-adapter`, back this class
 *   with Redis Hashes (`voice:trip:<tripId>`) and Lua atomic cap checks so the
 *   6-person cap and target socket lookups stay consistent across instances.
 */
export class VoiceRoomManager {
  private readonly rooms = new Map<string, Map<string, VoiceParticipant>>();
  private readonly socketIndex = new Map<string, Set<string>>(); // socketId -> Set<tripId>

  constructor(private readonly maxParticipants = 6) {}

  getLimit(): number {
    return this.maxParticipants;
  }

  join(
    tripId: string,
    input: { userId: string; displayName: string; socketId: string },
    now = new Date(),
  ): VoiceJoinResult {
    let room = this.rooms.get(tripId);
    if (!room) {
      room = new Map<string, VoiceParticipant>();
      this.rooms.set(tripId, room);
    }

    const existingForUser = room.get(input.userId);
    if (existingForUser && existingForUser.socketId === input.socketId) {
      const otherPeers = Array.from(room.values())
        .filter((p) => p.userId !== input.userId)
        .map(toPeerView);

      return {
        ok: true,
        participant: existingForUser,
        existingPeers: otherPeers,
        currentCount: room.size,
        limit: this.maxParticipants,
        replacedSocketId: null,
        alreadySameSocket: true,
      };
    }

    // Reconnecting user replacing their own previous socket never takes a second slot.
    let replacedSocketId: string | null = null;
    if (existingForUser) {
      replacedSocketId = existingForUser.socketId;
      this.unindexSocket(replacedSocketId, tripId);
      room.delete(input.userId);
    } else if (room.size >= this.maxParticipants) {
      return {
        ok: false,
        code: 'VOICE_FULL',
        currentCount: room.size,
        limit: this.maxParticipants,
      };
    }

    const participant: VoiceParticipant = {
      userId: input.userId,
      displayName: input.displayName,
      socketId: input.socketId,
      joinedAt: now.toISOString(),
      talking: false,
    };

    const existingPeers = Array.from(room.values()).map(toPeerView);
    room.set(input.userId, participant);
    this.indexSocket(input.socketId, tripId);

    return {
      ok: true,
      participant,
      existingPeers,
      currentCount: room.size,
      limit: this.maxParticipants,
      replacedSocketId,
      alreadySameSocket: false,
    };
  }

  /**
   * Removes a user's voice slot. When `expectedSocketId` is provided, removal
   * only succeeds if the slot still belongs to that exact socket — preventing a
   * late disconnect event from evicting a newer reconnected socket.
   */
  leave(tripId: string, userId: string, expectedSocketId?: string): VoiceLeaveResult {
    const room = this.rooms.get(tripId);
    if (!room) {
      return { tripId, userId, removed: false, participant: null };
    }

    const current = room.get(userId);
    if (!current) {
      return { tripId, userId, removed: false, participant: null };
    }

    if (expectedSocketId && current.socketId !== expectedSocketId) {
      return { tripId, userId, removed: false, participant: null };
    }

    room.delete(userId);
    this.unindexSocket(current.socketId, tripId);
    if (room.size === 0) {
      this.rooms.delete(tripId);
    }

    return { tripId, userId, removed: true, participant: current };
  }

  /**
   * Removes every voice slot owned by a disconnected socket so crashed clients
   * never leave ghost slots occupying the 6-person cap.
   */
  leaveAllForSocket(socketId: string): VoiceLeaveResult[] {
    const tripIds = this.socketIndex.get(socketId);
    if (!tripIds || tripIds.size === 0) {
      return [];
    }

    const results: VoiceLeaveResult[] = [];
    for (const tripId of Array.from(tripIds)) {
      const room = this.rooms.get(tripId);
      if (!room) {
        continue;
      }
      for (const participant of Array.from(room.values())) {
        if (participant.socketId === socketId) {
          results.push(this.leave(tripId, participant.userId, socketId));
        }
      }
    }
    this.socketIndex.delete(socketId);
    return results;
  }

  /**
   * Clears all voice participants when a trip ends.
   */
  leaveAllForTrip(tripId: string): VoiceParticipant[] {
    const room = this.rooms.get(tripId);
    if (!room) {
      return [];
    }
    const removed = Array.from(room.values());
    for (const p of removed) {
      this.unindexSocket(p.socketId, tripId);
    }
    this.rooms.delete(tripId);
    return removed;
  }

  setTalking(
    tripId: string,
    userId: string,
    socketId: string,
    talking: boolean,
  ): { ok: boolean; changed: boolean } {
    const room = this.rooms.get(tripId);
    const participant = room?.get(userId);
    if (!participant || participant.socketId !== socketId) {
      return { ok: false, changed: false };
    }
    const changed = participant.talking !== talking;
    participant.talking = talking;
    return { ok: true, changed };
  }

  isInVoice(tripId: string, userId: string, expectedSocketId?: string): boolean {
    const participant = this.rooms.get(tripId)?.get(userId);
    if (!participant) {
      return false;
    }
    if (expectedSocketId && participant.socketId !== expectedSocketId) {
      return false;
    }
    return true;
  }

  getSocketIdForPeer(tripId: string, userId: string): string | null {
    return this.rooms.get(tripId)?.get(userId)?.socketId ?? null;
  }

  getPeers(tripId: string, excludeUserId?: string): VoicePeerView[] {
    const room = this.rooms.get(tripId);
    if (!room) {
      return [];
    }
    const out: VoicePeerView[] = [];
    for (const p of room.values()) {
      if (excludeUserId && p.userId === excludeUserId) {
        continue;
      }
      out.push(toPeerView(p));
    }
    return out;
  }

  getRoomStatus(tripId: string): {
    currentCount: number;
    limit: number;
    participantUserIds: string[];
  } {
    const room = this.rooms.get(tripId);
    if (!room) {
      return { currentCount: 0, limit: this.maxParticipants, participantUserIds: [] };
    }
    return {
      currentCount: room.size,
      limit: this.maxParticipants,
      participantUserIds: Array.from(room.keys()),
    };
  }

  getParticipantSocketIds(tripId: string, excludeUserId?: string): string[] {
    const room = this.rooms.get(tripId);
    if (!room) {
      return [];
    }
    const ids: string[] = [];
    for (const p of room.values()) {
      if (excludeUserId && p.userId === excludeUserId) {
        continue;
      }
      ids.push(p.socketId);
    }
    return ids;
  }

  private indexSocket(socketId: string, tripId: string): void {
    let set = this.socketIndex.get(socketId);
    if (!set) {
      set = new Set<string>();
      this.socketIndex.set(socketId, set);
    }
    set.add(tripId);
  }

  private unindexSocket(socketId: string, tripId: string): void {
    const set = this.socketIndex.get(socketId);
    if (!set) {
      return;
    }
    set.delete(tripId);
    if (set.size === 0) {
      this.socketIndex.delete(socketId);
    }
  }
}

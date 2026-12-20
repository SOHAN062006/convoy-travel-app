export type PresenceStatus = 'online' | 'offline';
export type MemberRole = 'owner' | 'member';

export interface MemberLocationPoint {
  lat: number;
  lng: number;
  timestamp: string;
}

export interface TripMemberPresence {
  userId: string;
  displayName: string;
  role: MemberRole;
  status: PresenceStatus;
  location: MemberLocationPoint | null;
  lastSeenAt: string | null;
}

export interface LocationUpdatedEvent {
  tripId: string;
  userId: string;
  displayName: string;
  lat: number;
  lng: number;
  timestamp: string;
  status: 'online';
}

export interface MemberOnlineEvent {
  tripId: string;
  userId: string;
  displayName: string;
  timestamp: string;
  status: 'online';
}

export interface MemberOfflineEvent {
  tripId: string;
  userId: string;
  displayName: string;
  lastSeenAt: string;
  status: 'offline';
}

export interface MemberLeftEvent {
  tripId: string;
  userId: string;
  newOwnerId: string | null;
}

export interface TripMarkerModel {
  userId: string;
  displayName: string;
  role: MemberRole;
  status: PresenceStatus;
  isCurrentUser: boolean;
  lat: number;
  lng: number;
  lastSeenAt: string | null;
  label: string;
  secondaryLabel: string | null;
  zIndexOffset: number;
}

/**
 * Formats an ISO timestamp as a concise relative duration for disconnected pins
 * and roster rows (e.g. "just now", "24s ago", "5m ago", "2h ago", "3d ago").
 */
export function formatLastSeen(isoTimestamp: string | null, nowMs: number = Date.now()): string {
  if (!isoTimestamp) {
    return 'unknown';
  }
  const thenMs = Date.parse(isoTimestamp);
  if (Number.isNaN(thenMs)) {
    return 'unknown';
  }

  const diffSeconds = Math.max(0, Math.floor((nowMs - thenMs) / 1000));
  if (diffSeconds < 10) {
    return 'just now';
  }
  if (diffSeconds < 60) {
    return `${diffSeconds}s ago`;
  }
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) {
    return `${diffMinutes}m ago`;
  }
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

/**
 * Hydrates member presence from a `trip:snapshot` payload idempotently.
 * Deduplicates by `userId` with zero hardcoded cap on group size.
 */
export function hydrateFromSnapshot(
  snapshotMembers: readonly TripMemberPresence[],
): TripMemberPresence[] {
  const byUserId = new Map<string, TripMemberPresence>();
  for (const member of snapshotMembers) {
    byUserId.set(member.userId, {
      userId: member.userId,
      displayName: member.displayName,
      role: member.role,
      status: member.status,
      location: member.location ? { ...member.location } : null,
      lastSeenAt: member.lastSeenAt,
    });
  }
  return Array.from(byUserId.values());
}

/**
 * Applies a live `location:updated` event (idempotent). Preserves role metadata
 * if the member is already known, and marks them online.
 */
export function applyLocationUpdate(
  members: readonly TripMemberPresence[],
  event: LocationUpdatedEvent,
): TripMemberPresence[] {
  let found = false;
  const next = members.map((member) => {
    if (member.userId !== event.userId) {
      return member;
    }
    found = true;
    return {
      ...member,
      displayName: event.displayName || member.displayName,
      status: 'online' as const,
      location: {
        lat: event.lat,
        lng: event.lng,
        timestamp: event.timestamp,
      },
      lastSeenAt: event.timestamp,
    };
  });

  if (!found) {
    next.push({
      userId: event.userId,
      displayName: event.displayName,
      role: 'member',
      status: 'online',
      location: {
        lat: event.lat,
        lng: event.lng,
        timestamp: event.timestamp,
      },
      lastSeenAt: event.timestamp,
    });
  }

  return next;
}

/**
 * Applies a `member:online` presence event while keeping any previously
 * persisted location so the pin stays on the map.
 */
export function applyMemberOnline(
  members: readonly TripMemberPresence[],
  event: MemberOnlineEvent,
): TripMemberPresence[] {
  let found = false;
  const next = members.map((member) => {
    if (member.userId !== event.userId) {
      return member;
    }
    found = true;
    return {
      ...member,
      displayName: event.displayName || member.displayName,
      status: 'online' as const,
      lastSeenAt: event.timestamp,
    };
  });

  if (!found) {
    next.push({
      userId: event.userId,
      displayName: event.displayName,
      role: 'member',
      status: 'online',
      location: null,
      lastSeenAt: event.timestamp,
    });
  }

  return next;
}

/**
 * Applies a `member:offline` event. Intentionally retains the member and their
 * last-known coordinates so the map displays a faded "last seen [time ago]" pin.
 */
export function applyMemberOffline(
  members: readonly TripMemberPresence[],
  event: MemberOfflineEvent,
): TripMemberPresence[] {
  let found = false;
  const next = members.map((member) => {
    if (member.userId !== event.userId) {
      return member;
    }
    found = true;
    return {
      ...member,
      displayName: event.displayName || member.displayName,
      status: 'offline' as const,
      lastSeenAt: event.lastSeenAt,
    };
  });

  // Never resurrect a departed member if a trailing member:offline arrives after member:left.
  return found ? next : [...members];
}

/**
 * Applies a `member:left` event (from REST leave) and transfers owner badge if indicated.
 */
export function applyMemberLeft(
  members: readonly TripMemberPresence[],
  event: MemberLeftEvent,
): TripMemberPresence[] {
  return members
    .filter((member) => member.userId !== event.userId)
    .map((member) => {
      if (event.newOwnerId && member.userId === event.newOwnerId) {
        return { ...member, role: 'owner' as const };
      }
      return member;
    });
}

function isValidCoordinate(location: MemberLocationPoint | null): location is MemberLocationPoint {
  return (
    location !== null &&
    Number.isFinite(location.lat) &&
    Number.isFinite(location.lng) &&
    location.lat >= -90 &&
    location.lat <= 90 &&
    location.lng >= -180 &&
    location.lng <= 180
  );
}

/**
 * Converts trip member presence rows into map marker view models.
 * Returns one marker per member with valid coordinates — no fixed marker cap.
 */
export function buildMapMarkers(
  members: readonly TripMemberPresence[],
  currentUserId: string | null,
  nowMs: number = Date.now(),
): TripMarkerModel[] {
  const markers: TripMarkerModel[] = [];

  for (const member of members) {
    if (!isValidCoordinate(member.location)) {
      continue;
    }
    const isCurrentUser = Boolean(currentUserId && member.userId === currentUserId);
    const isOnline = member.status === 'online';
    const seenIso = member.lastSeenAt ?? member.location.timestamp;

    markers.push({
      userId: member.userId,
      displayName: member.displayName,
      role: member.role,
      status: member.status,
      isCurrentUser,
      lat: member.location.lat,
      lng: member.location.lng,
      lastSeenAt: seenIso,
      label: isCurrentUser ? 'You' : member.displayName,
      secondaryLabel: isOnline ? null : `last seen ${formatLastSeen(seenIso, nowMs)}`,
      zIndexOffset: isCurrentUser ? 300 : isOnline ? 200 : 100,
    });
  }

  return markers;
}

/**
 * Counts how many markers will render on the map for a given member snapshot.
 */
export function countMarkersFromSnapshot(members: readonly TripMemberPresence[]): number {
  return buildMapMarkers(members, null).length;
}

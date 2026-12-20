import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyLocationUpdate,
  applyMemberLeft,
  applyMemberOffline,
  applyMemberOnline,
  buildMapMarkers,
  countMarkersFromSnapshot,
  formatLastSeen,
  hydrateFromSnapshot,
  type TripMemberPresence,
} from '../../lib/tripPresence.ts';

describe('Frontend Stage 2 — Snapshot Marker Count & Presence Helpers', () => {
  it('computes marker count from a mock snapshot (only members with valid coordinates)', () => {
    const now = Date.parse('2026-12-20T12:00:00.000Z');
    const mockSnapshot: TripMemberPresence[] = [
      {
        userId: 'u-1',
        displayName: 'Lead Van',
        role: 'owner',
        status: 'online',
        location: { lat: 37.7749, lng: -122.4194, timestamp: '2026-12-20T11:59:55.000Z' },
        lastSeenAt: '2026-12-20T11:59:55.000Z',
      },
      {
        userId: 'u-2',
        displayName: 'Moto Two',
        role: 'member',
        status: 'offline',
        location: { lat: 37.7812, lng: -122.411, timestamp: '2026-12-20T11:52:00.000Z' },
        lastSeenAt: '2026-12-20T11:55:00.000Z',
      },
      {
        userId: 'u-3',
        displayName: 'New Joiner',
        role: 'member',
        status: 'online',
        location: null, // No GPS fix yet — should NOT produce a map marker
        lastSeenAt: '2026-12-20T11:59:50.000Z',
      },
    ];

    const hydrated = hydrateFromSnapshot(mockSnapshot);
    assert.equal(hydrated.length, 3);
    assert.equal(countMarkersFromSnapshot(hydrated), 2);

    const markers = buildMapMarkers(hydrated, 'u-1', now);
    assert.equal(markers.length, 2);

    const me = markers.find((m) => m.userId === 'u-1')!;
    assert.equal(me.isCurrentUser, true);
    assert.equal(me.label, 'You');
    assert.equal(me.secondaryLabel, null);

    const offline = markers.find((m) => m.userId === 'u-2')!;
    assert.equal(offline.status, 'offline');
    assert.equal(offline.label, 'Moto Two');
    assert.equal(offline.secondaryLabel, 'last seen 5m ago');
  });

  it('imposes no fixed cap on snapshot markers for large trips', () => {
    const members: TripMemberPresence[] = Array.from({ length: 14 }, (_, i) => ({
      userId: `u-${i}`,
      displayName: `Vehicle ${i + 1}`,
      role: i === 0 ? 'owner' : 'member',
      status: i % 3 === 0 ? 'offline' : 'online',
      location: {
        lat: 37.5 + i * 0.01,
        lng: -122.4 + i * 0.01,
        timestamp: '2026-12-20T11:58:00.000Z',
      },
      lastSeenAt: '2026-12-20T11:58:00.000Z',
    }));

    assert.equal(countMarkersFromSnapshot(members), 14);
    assert.equal(buildMapMarkers(members, 'u-0').length, 14);
  });

  it('keeps disconnected members pinned with updated lastSeenAt and handles live updates idempotently', () => {
    let state = hydrateFromSnapshot([
      {
        userId: 'u-1',
        displayName: 'Lead',
        role: 'owner',
        status: 'online',
        location: { lat: 37.7, lng: -122.4, timestamp: '2026-12-20T11:50:00.000Z' },
        lastSeenAt: '2026-12-20T11:50:00.000Z',
      },
    ]);

    state = applyLocationUpdate(state, {
      tripId: 't-1',
      userId: 'u-2',
      displayName: 'Camper',
      lat: 37.72,
      lng: -122.42,
      timestamp: '2026-12-20T11:55:00.000Z',
      status: 'online',
    });
    // Re-applying identical location update does not duplicate member
    state = applyLocationUpdate(state, {
      tripId: 't-1',
      userId: 'u-2',
      displayName: 'Camper',
      lat: 37.72,
      lng: -122.42,
      timestamp: '2026-12-20T11:55:00.000Z',
      status: 'online',
    });
    assert.equal(state.length, 2);

    // Offline event retains marker & coordinates
    state = applyMemberOffline(state, {
      tripId: 't-1',
      userId: 'u-2',
      displayName: 'Camper',
      lastSeenAt: '2026-12-20T11:58:00.000Z',
      status: 'offline',
    });
    assert.equal(countMarkersFromSnapshot(state), 2);
    assert.equal(state.find((m) => m.userId === 'u-2')?.status, 'offline');

    // Coming back online preserves previous location
    state = applyMemberOnline(state, {
      tripId: 't-1',
      userId: 'u-2',
      displayName: 'Camper',
      timestamp: '2026-12-20T11:59:00.000Z',
      status: 'online',
    });
    assert.equal(state.find((m) => m.userId === 'u-2')?.location?.lat, 37.72);
    assert.equal(state.find((m) => m.userId === 'u-2')?.status, 'online');

    // Leaving removes member and promotes newOwnerId
    state = applyMemberLeft(state, {
      tripId: 't-1',
      userId: 'u-1',
      newOwnerId: 'u-2',
    });
    assert.equal(state.length, 1);
    assert.equal(state[0].role, 'owner');

    // A trailing member:offline for the already-departed user must NOT resurrect a ghost row
    state = applyMemberOffline(state, {
      tripId: 't-1',
      userId: 'u-1',
      displayName: 'Lead',
      lastSeenAt: '2026-12-20T12:00:00.000Z',
      status: 'offline',
    });
    assert.equal(state.length, 1);
    assert.equal(state[0].userId, 'u-2');
  });

  it('formats relative last-seen labels accurately', () => {
    const now = Date.parse('2026-12-20T12:00:00.000Z');
    assert.equal(formatLastSeen('2026-12-20T11:59:55.000Z', now), 'just now');
    assert.equal(formatLastSeen('2026-12-20T11:59:20.000Z', now), '40s ago');
    assert.equal(formatLastSeen('2026-12-20T11:45:00.000Z', now), '15m ago');
    assert.equal(formatLastSeen('2026-12-20T09:00:00.000Z', now), '3h ago');
    assert.equal(formatLastSeen('2026-12-18T12:00:00.000Z', now), '2d ago');
    assert.equal(formatLastSeen(null, now), 'unknown');
  });
});

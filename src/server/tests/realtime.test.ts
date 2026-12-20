import test from 'node:test';
import assert from 'node:assert/strict';
import { io as createClient, type Socket } from 'socket.io-client';
import {
  REALTIME_EVENTS,
  type AckResponse,
  type LocationUpdatedPayload,
  type MemberLeftPayload,
  type MemberOfflinePayload,
  type TripSnapshotPayload,
} from '../realtime/events.ts';
import { signupTestUser, startTestServer } from './testHelpers.ts';

function connectSocket(baseUrl: string, token?: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createClient(baseUrl, {
      auth: token ? { token } : undefined,
      transports: ['websocket'],
      reconnection: false,
      timeout: 5000,
    });

    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => {
      socket.close();
      reject(err);
    });
  });
}

function waitForEvent<T>(socket: Socket, event: string, timeoutMs = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for event "${event}"`));
    }, timeoutMs);

    const handler = (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    };
    socket.once(event, handler);
  });
}

async function createTrip(baseUrl: string, token: string, name: string) {
  const res = await fetch(`${baseUrl}/api/trips`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ name }),
  });
  assert.equal(res.status, 201);
  return ((await res.json()) as { trip: { id: string; joinCode: string } }).trip;
}

async function joinTripHttp(baseUrl: string, token: string, joinCode: string) {
  const res = await fetch(`${baseUrl}/api/trips/join`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ joinCode }),
  });
  assert.equal(res.status, 200);
}

test('Socket.IO rejects unauthenticated and invalid-token handshakes', async () => {
  const srv = await startTestServer({ withRealtime: true });
  try {
    await assert.rejects(() => connectSocket(srv.baseUrl), /UNAUTHORIZED/);
    await assert.rejects(() => connectSocket(srv.baseUrl, 'bad.jwt.token'), /UNAUTHORIZED/);
  } finally {
    await srv.close();
  }
});

test('join room enforces trip membership and returns current snapshot', async () => {
  const srv = await startTestServer({ withRealtime: true });
  const sockets: Socket[] = [];
  try {
    const owner = await signupTestUser(srv.baseUrl, 'ws-owner@example.com', 'Password123!', 'Owner');
    const outsider = await signupTestUser(srv.baseUrl, 'ws-out@example.com', 'Password123!', 'Outsider');
    const trip = await createTrip(srv.baseUrl, owner.token, 'Sierra Pass');

    const ownerSock = await connectSocket(srv.baseUrl, owner.token);
    const outsiderSock = await connectSocket(srv.baseUrl, outsider.token);
    sockets.push(ownerSock, outsiderSock);

    const joinOk = await ownerSock.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: trip.id }) as AckResponse<TripSnapshotPayload>;
    assert.equal(joinOk.ok, true);
    if (joinOk.ok) {
      assert.equal(joinOk.tripId, trip.id);
      assert.equal(joinOk.members.length, 1);
      assert.equal(joinOk.members[0].userId, owner.user.id);
      assert.equal(joinOk.members[0].status, 'online');
    }

    const denied = await outsiderSock.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: trip.id }) as AckResponse;
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.error.code, 'FORBIDDEN');
    }
  } finally {
    for (const s of sockets) s.close();
    await srv.close();
  }
});

test('location broadcast reaches only same-trip members, validates coords, and rate-limits spam', async () => {
  const srv = await startTestServer({
    withRealtime: true,
    config: { locationMinIntervalMs: 2000 },
  });
  const sockets: Socket[] = [];
  try {
    const alice = await signupTestUser(srv.baseUrl, 'alice-loc@example.com', 'Password123!', 'Alice');
    const bob = await signupTestUser(srv.baseUrl, 'bob-loc@example.com', 'Password123!', 'Bob');
    const charlie = await signupTestUser(srv.baseUrl, 'charlie-loc@example.com', 'Password123!', 'Charlie');

    const tripA = await createTrip(srv.baseUrl, alice.token, 'Trip Alpha');
    await joinTripHttp(srv.baseUrl, bob.token, tripA.joinCode);
    const tripB = await createTrip(srv.baseUrl, charlie.token, 'Trip Beta');

    const aliceSock = await connectSocket(srv.baseUrl, alice.token);
    const bobSock = await connectSocket(srv.baseUrl, bob.token);
    const charlieSock = await connectSocket(srv.baseUrl, charlie.token);
    sockets.push(aliceSock, bobSock, charlieSock);

    await aliceSock.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: tripA.id });
    await bobSock.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: tripA.id });
    await charlieSock.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: tripB.id });

    let charlieReceived = false;
    let aliceSelfEcho = false;
    charlieSock.on(REALTIME_EVENTS.LOCATION_UPDATED, () => {
      charlieReceived = true;
    });
    aliceSock.on(REALTIME_EVENTS.LOCATION_UPDATED, () => {
      aliceSelfEcho = true;
    });

    // Invalid coordinates are rejected and never broadcast
    const badCoord = await aliceSock.emitWithAck(REALTIME_EVENTS.LOCATION_UPDATE, {
      tripId: tripA.id,
      lat: 120,
      lng: -122.4194,
      timestamp: new Date().toISOString(),
    }) as AckResponse;
    assert.equal(badCoord.ok, false);
    if (!badCoord.ok) {
      assert.equal(badCoord.error.code, 'VALIDATION_ERROR');
    }

    // Valid location update from Alice reaches Bob in Trip Alpha
    const bobLocationPromise = waitForEvent<LocationUpdatedPayload>(
      bobSock,
      REALTIME_EVENTS.LOCATION_UPDATED,
    );
    const ts = new Date().toISOString();
    const okAck = await aliceSock.emitWithAck(REALTIME_EVENTS.LOCATION_UPDATE, {
      tripId: tripA.id,
      lat: 37.7749,
      lng: -122.4194,
      timestamp: ts,
    }) as AckResponse;
    assert.equal(okAck.ok, true);

    const received = await bobLocationPromise;
    assert.equal(received.tripId, tripA.id);
    assert.equal(received.userId, alice.user.id);
    assert.equal(received.lat, 37.7749);
    assert.equal(received.lng, -122.4194);
    assert.equal(received.status, 'online');

    // Immediate second emit from Alice is rate-limited
    const spamAck = await aliceSock.emitWithAck(REALTIME_EVENTS.LOCATION_UPDATE, {
      tripId: tripA.id,
      lat: 37.78,
      lng: -122.41,
      timestamp: new Date().toISOString(),
    }) as AckResponse;
    assert.equal(spamAck.ok, false);
    if (!spamAck.ok) {
      assert.equal(spamAck.error.code, 'RATE_LIMITED');
      assert.ok((spamAck.error.retryAfterMs ?? 0) > 0);
    }

    // Wait briefly to confirm no leakage to Trip Beta or sender echo
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(charlieReceived, false);
    assert.equal(aliceSelfEcho, false);
  } finally {
    for (const s of sockets) s.close();
    await srv.close();
  }
});

test('disconnect triggers last-seen state and reconnect snapshot hydrates persisted locations across restarts', async () => {
  const srv1 = await startTestServer({
    withRealtime: true,
    config: { locationMinIntervalMs: 0 },
  });
  const sharedUserRepo = srv1.userRepo;
  const sharedTripRepo = srv1.tripRepo;

  let srv2: Awaited<ReturnType<typeof startTestServer>> | undefined;
  const sockets: Socket[] = [];

  try {
    const alice = await signupTestUser(srv1.baseUrl, 'recon-a@example.com', 'Password123!', 'Alice');
    const bob = await signupTestUser(srv1.baseUrl, 'recon-b@example.com', 'Password123!', 'Bob');
    const trip = await createTrip(srv1.baseUrl, alice.token, 'Big Sur');
    await joinTripHttp(srv1.baseUrl, bob.token, trip.joinCode);

    const aliceSock = await connectSocket(srv1.baseUrl, alice.token);
    const bobSock = await connectSocket(srv1.baseUrl, bob.token);
    sockets.push(aliceSock, bobSock);

    await aliceSock.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: trip.id });
    await bobSock.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: trip.id });

    // Bob shares his last known location
    const bobPosAck = await bobSock.emitWithAck(REALTIME_EVENTS.LOCATION_UPDATE, {
      tripId: trip.id,
      lat: 36.2704,
      lng: -121.8081,
      timestamp: new Date().toISOString(),
    }) as AckResponse;
    assert.equal(bobPosAck.ok, true);

    // Bob disconnects -> Alice receives member:offline with lastSeenAt
    const offlinePromise = waitForEvent<MemberOfflinePayload>(
      aliceSock,
      REALTIME_EVENTS.MEMBER_OFFLINE,
    );
    bobSock.disconnect();
    const offlineEvent = await offlinePromise;
    assert.equal(offlineEvent.tripId, trip.id);
    assert.equal(offlineEvent.userId, bob.user.id);
    assert.equal(offlineEvent.status, 'offline');
    assert.ok(!Number.isNaN(new Date(offlineEvent.lastSeenAt).getTime()));

    // Simulate a full server restart backed by the same persisted database state
    aliceSock.close();
    await srv1.close();

    srv2 = await startTestServer({
      withRealtime: true,
      userRepo: sharedUserRepo,
      tripRepo: sharedTripRepo,
      config: { locationMinIntervalMs: 0 },
    });

    const aliceReconnected = await connectSocket(srv2.baseUrl, alice.token);
    sockets.push(aliceReconnected);

    const snapAck = await aliceReconnected.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, {
      tripId: trip.id,
    }) as AckResponse<TripSnapshotPayload>;
    assert.equal(snapAck.ok, true);
    if (snapAck.ok) {
      const bobMember = snapAck.members.find((m) => m.userId === bob.user.id);
      assert.ok(bobMember);
      assert.equal(bobMember.status, 'offline');
      assert.equal(bobMember.location?.lat, 36.2704);
      assert.equal(bobMember.location?.lng, -121.8081);
      assert.ok(bobMember.lastSeenAt);
    }
  } finally {
    for (const s of sockets) s.close();
    if (srv2) {
      await srv2.close();
    } else {
      await srv1.close();
    }
  }
});

test('REST trip leave broadcasts member:left and evicts departing member from room', async () => {
  const srv = await startTestServer({
    withRealtime: true,
    config: { locationMinIntervalMs: 0 },
  });
  const sockets: Socket[] = [];
  try {
    const owner = await signupTestUser(srv.baseUrl, 'evict-o@example.com', 'Password123!', 'Owner');
    const guest = await signupTestUser(srv.baseUrl, 'evict-g@example.com', 'Password123!', 'Guest');
    const trip = await createTrip(srv.baseUrl, owner.token, 'Highway 1');
    await joinTripHttp(srv.baseUrl, guest.token, trip.joinCode);

    const ownerSock = await connectSocket(srv.baseUrl, owner.token);
    const guestSock = await connectSocket(srv.baseUrl, guest.token);
    sockets.push(ownerSock, guestSock);

    await ownerSock.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: trip.id });
    await guestSock.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: trip.id });

    const leftPromise = waitForEvent<MemberLeftPayload>(ownerSock, REALTIME_EVENTS.MEMBER_LEFT);
    const leaveRes = await fetch(`${srv.baseUrl}/api/trips/${trip.id}/leave`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${guest.token}` },
    });
    assert.equal(leaveRes.status, 200);

    const leftEvent = await leftPromise;
    assert.equal(leftEvent.tripId, trip.id);
    assert.equal(leftEvent.userId, guest.user.id);

    // Guest can no longer emit location updates to that room
    const blockedAck = await guestSock.emitWithAck(REALTIME_EVENTS.LOCATION_UPDATE, {
      tripId: trip.id,
      lat: 37.0,
      lng: -122.0,
      timestamp: new Date().toISOString(),
    }) as AckResponse;
    assert.equal(blockedAck.ok, false);
    if (!blockedAck.ok) {
      assert.equal(blockedAck.error.code, 'FORBIDDEN');
    }
  } finally {
    for (const s of sockets) s.close();
    await srv.close();
  }
});

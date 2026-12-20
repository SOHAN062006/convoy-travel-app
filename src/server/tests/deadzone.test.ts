import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import {
  buildSegmentCellFromPoint,
  decodeGeohashBounds,
  encodeGeohash,
  segmentRoute,
} from '../deadzone/geohash.ts';
import {
  OPENCELLID_HEURISTIC_SOURCE,
  classifySegmentFromTowers,
  importHeuristicBaselineForRoute,
} from '../deadzone/heuristicImporter.ts';
import { createOpenCellIdProvider, type CellTowerProvider } from '../deadzone/opencellid.ts';
import { REALTIME_EVENTS } from '../realtime/events.ts';
import { isAbruptDisconnectReason } from '../realtime/index.ts';
import {
  InMemoryDeadZoneRepository,
  signupTestUser,
  startTestServer,
  type TestServerHandle,
} from './testHelpers.ts';

function connectSocket(baseUrl: string, token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(baseUrl, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Timed out connecting test socket.'));
    }, 5_000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function emitWithAck<T = Record<string, unknown>>(
  socket: ClientSocket,
  event: string,
  payload: unknown,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Ack timeout for ${event}`)), 5_000);
    socket.emit(event, payload, (response: T) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

async function createTrip(baseUrl: string, token: string, name: string): Promise<{ id: string; joinCode: string }> {
  const res = await fetch(`${baseUrl}/api/trips`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ name }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { trip: { id: string; joinCode: string } };
  return body.trip;
}

async function waitFor<T>(predicate: () => T | undefined, timeoutMs = 4_000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = predicate();
    if (value !== undefined) return value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for condition.');
}

function terminateUnderlyingTransport(socket: ClientSocket): void {
  const transport = socket.io.engine?.transport as unknown as { ws?: { terminate?: () => void } } | undefined;
  if (transport?.ws?.terminate) {
    transport.ws.terminate();
    return;
  }
  throw new Error('Could not access raw WebSocket transport to simulate abrupt disconnect.');
}

describe('Geohash route segmentation', () => {
  it('buckets identical and nearby points into the same deterministic cell', () => {
    const g1 = encodeGeohash(36.2704, -121.8081, 6);
    const g2 = encodeGeohash(36.2704, -121.8081, 6);
    const nearby = encodeGeohash(36.2705, -121.8082, 6);
    const farAway = encodeGeohash(36.1612, -121.6716, 6);

    assert.equal(g1, g2);
    assert.equal(g1, nearby);
    assert.notEqual(g1, farAway);

    const bounds = decodeGeohashBounds(g1);
    assert.ok(bounds.minLat <= 36.2704 && 36.2704 <= bounds.maxLat);
    assert.ok(bounds.minLng <= -121.8081 && -121.8081 <= bounds.maxLng);
  });

  it('interpolates long highway legs with no skipped intermediate cells', () => {
    const cells = segmentRoute(
      [
        { lat: 36.2704, lng: -121.8081 },
        { lat: 36.215, lng: -121.741 },
      ],
      6,
      250,
    );
    assert.ok(cells.length > 5, `Expected interpolated cells, got ${cells.length}`);
    const unique = new Set(cells.map((c) => c.geohash));
    assert.equal(unique.size, cells.length, 'Segments should be deduplicated');
  });

  it('rejects out-of-range coordinates', () => {
    assert.throws(() => encodeGeohash(91, 0, 6), RangeError);
    assert.throws(() => encodeGeohash(0, -181, 6), RangeError);
  });
});

describe('Heuristic baseline importer & OpenCelliD client', () => {
  it('classifies tower density heuristically and never marks segments confirmed', () => {
    const cell = buildSegmentCellFromPoint(36.1612, -121.6716, 6);

    const none = classifySegmentFromTowers(cell, [], 5000);
    assert.equal(none.classification, 'estimated_dead_zone');
    assert.equal(none.nearbyTowerCount, 0);
    assert.equal(none.isConfirmed, false);
    assert.equal(none.source, OPENCELLID_HEURISTIC_SOURCE);

    // Single distant tower (~3.8 km north) -> still estimated_dead_zone with lower confidence.
    const singleFar = classifySegmentFromTowers(
      cell,
      [{ id: 't-far', lat: cell.centerLat + 0.034, lng: cell.centerLng }],
      5000,
    );
    assert.equal(singleFar.classification, 'estimated_dead_zone');
    assert.equal(singleFar.nearbyTowerCount, 1);
    assert.equal(singleFar.isConfirmed, false);
    assert.ok(singleFar.confidence < none.confidence);

    // Multiple nearby towers -> likely_covered, still unconfirmed heuristic.
    const covered = classifySegmentFromTowers(
      cell,
      [
        { id: 't-1', lat: cell.centerLat + 0.005, lng: cell.centerLng },
        { id: 't-2', lat: cell.centerLat - 0.004, lng: cell.centerLng + 0.004 },
      ],
      5000,
    );
    assert.equal(covered.classification, 'likely_covered');
    assert.equal(covered.nearbyTowerCount, 2);
    assert.equal(covered.isConfirmed, false);
  });

  it('imports route baseline idempotently against sample tower data', async () => {
    const repo = new InMemoryDeadZoneRepository();
    const provider: CellTowerProvider = {
      async fetchTowersInBbox() {
        return [
          { id: 'tower-a', lat: 36.271, lng: -121.809, radio: 'LTE' },
          { id: 'tower-b', lat: 36.268, lng: -121.805, radio: 'NR' },
        ];
      },
    };
    const route = [
      { lat: 36.2704, lng: -121.8081 },
      { lat: 36.1612, lng: -121.6716 },
    ];

    const first = await importHeuristicBaselineForRoute(route, provider, repo, {
      precision: 6,
      searchRadiusMeters: 5000,
    });
    assert.ok(first.segmentsProcessed > 5);
    assert.ok(first.estimatedDeadZones > 0);
    assert.ok(first.likelyCovered > 0);
    assert.equal(first.source, OPENCELLID_HEURISTIC_SOURCE);
    assert.ok(first.results.every((r) => r.isConfirmed === false));

    const segmentCountAfterFirst = repo.segmentsByGeohash.size;
    const estimateCountAfterFirst = repo.estimatesByKey.size;

    const second = await importHeuristicBaselineForRoute(route, provider, repo, {
      precision: 6,
      searchRadiusMeters: 5000,
    });
    assert.equal(second.segmentsProcessed, first.segmentsProcessed);
    assert.equal(repo.segmentsByGeohash.size, segmentCountAfterFirst);
    assert.equal(repo.estimatesByKey.size, estimateCountAfterFirst);
  });

  it('validates OpenCelliD responses and never leaks API key on error', async () => {
    const secretKey = 'super-secret-opencellid-key-12345';

    const okProvider = createOpenCellIdProvider({
      apiKey: secretKey,
      maxTileDegrees: 0.1,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            cells: [
              { lat: 36.27, lon: -121.81, mcc: 310, mnc: 410, lac: 1, cellid: 99, radio: 'LTE' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });
    const towers = await okProvider.fetchTowersInBbox({
      minLat: 36.26,
      minLng: -121.82,
      maxLat: 36.28,
      maxLng: -121.8,
    });
    assert.equal(towers.length, 1);
    assert.equal(towers[0].radio, 'LTE');

    const emptyProvider = createOpenCellIdProvider({
      apiKey: secretKey,
      maxTileDegrees: 0.1,
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: 'No cells found', code: 1 }), { status: 200 }),
    });
    const none = await emptyProvider.fetchTowersInBbox({
      minLat: 36.26,
      minLng: -121.82,
      maxLat: 36.28,
      maxLng: -121.8,
    });
    assert.deepEqual(none, []);

    const errorProvider = createOpenCellIdProvider({
      apiKey: secretKey,
      maxTileDegrees: 0.1,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ error: `BBOX too big for ${secretKey}`, code: 3 }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        ),
    });
    await assert.rejects(
      () =>
        errorProvider.fetchTowersInBbox({
          minLat: 36.26,
          minLng: -121.82,
          maxLat: 36.28,
          maxLng: -121.8,
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(msg.includes('400'));
        assert.ok(msg.includes('BBOX too big'));
        assert.ok(!msg.includes(secretKey), 'Error message must never leak API key');
        return true;
      },
    );

    const cappedProvider = createOpenCellIdProvider({
      apiKey: secretKey,
      maxTileDegrees: 0.015,
      maxTiles: 2,
      fetchImpl: async () => new Response(JSON.stringify({ cells: [] }), { status: 200 }),
    });
    await assert.rejects(
      () =>
        cappedProvider.fetchTowersInBbox({
          minLat: 36.2,
          minLng: -121.85,
          maxLat: 36.3,
          maxLng: -121.75,
        }),
      /max 2/i,
    );

    const badShapeProvider = createOpenCellIdProvider({
      apiKey: secretKey,
      maxTileDegrees: 0.1,
      fetchImpl: async () => new Response(JSON.stringify({ unexpected: true }), { status: 200 }),
    });
    await assert.rejects(
      () =>
        badShapeProvider.fetchTowersInBbox({
          minLat: 36.26,
          minLng: -121.82,
          maxLat: 36.28,
          maxLng: -121.8,
        }),
      /validation failed/i,
    );
  });
});

describe('Abrupt vs graceful disconnect logging', () => {
  let srv: TestServerHandle;

  before(async () => {
    srv = await startTestServer({
      withRealtime: true,
      config: { locationMinIntervalMs: 100, segmentGeohashPrecision: 6 },
    });
  });

  after(async () => {
    await srv.close();
  });

  it('classifies Socket.IO disconnect reasons accurately', () => {
    assert.equal(isAbruptDisconnectReason('client namespace disconnect'), false);
    assert.equal(isAbruptDisconnectReason('server namespace disconnect'), false);
    assert.equal(isAbruptDisconnectReason('server shutting down'), false);
    assert.equal(isAbruptDisconnectReason('forced server close'), false);
    assert.equal(isAbruptDisconnectReason('transport close'), true);
    assert.equal(isAbruptDisconnectReason('ping timeout'), true);
    assert.equal(isAbruptDisconnectReason('transport error'), true);
  });

  it('logs abrupt disconnects to the shared segment with tripId across independent trips', async () => {
    const startCount = srv.deadZoneRepo.dropoutEvents.length;

    const u1 = await signupTestUser(srv.baseUrl, 'dz-trip1@convoy.local');
    const u2 = await signupTestUser(srv.baseUrl, 'dz-trip2@convoy.local');
    const trip1 = await createTrip(srv.baseUrl, u1.token, 'Trip One');
    const trip2 = await createTrip(srv.baseUrl, u2.token, 'Trip Two');

    const s1 = await connectSocket(srv.baseUrl, u1.token);
    const s2 = await connectSocket(srv.baseUrl, u2.token);

    await emitWithAck(s1, REALTIME_EVENTS.TRIP_JOIN, { tripId: trip1.id });
    await emitWithAck(s2, REALTIME_EVENTS.TRIP_JOIN, { tripId: trip2.id });

    const ts1 = new Date().toISOString();
    const ts2 = new Date().toISOString();
    await emitWithAck(s1, REALTIME_EVENTS.LOCATION_UPDATE, {
      tripId: trip1.id,
      lat: 36.1612,
      lng: -121.6716,
      timestamp: ts1,
    });
    // Slightly shifted point inside the same precision-6 geohash cell.
    await emitWithAck(s2, REALTIME_EVENTS.LOCATION_UPDATE, {
      tripId: trip2.id,
      lat: 36.1613,
      lng: -121.6717,
      timestamp: ts2,
    });

    terminateUnderlyingTransport(s1);
    terminateUnderlyingTransport(s2);

    await waitFor(() =>
      srv.deadZoneRepo.dropoutEvents.length >= startCount + 2 ? true : undefined,
    );

    const added = srv.deadZoneRepo.dropoutEvents.slice(startCount);
    const e1 = added.find((e) => e.tripId === trip1.id);
    const e2 = added.find((e) => e.tripId === trip2.id);

    assert.ok(e1, 'Expected candidate dropout for trip 1');
    assert.ok(e2, 'Expected candidate dropout for trip 2');
    assert.equal(e1.segmentId, e2.segmentId, 'Independent trips must share the same segment');
    assert.equal(e1.geohash, e2.geohash);
    assert.equal(e1.geohash, encodeGeohash(36.1612, -121.6716, 6));
    assert.equal(e1.userId, u1.user.id);
    assert.equal(e2.userId, u2.user.id);
    assert.equal(e1.validated, false);
    assert.equal(e2.validated, false);
    assert.ok(isAbruptDisconnectReason(e1.disconnectReason));
  });

  it('does NOT log graceful disconnects, explicit room leaves, or normal socket closes', async () => {
    const startCount = srv.deadZoneRepo.dropoutEvents.length;

    const uGraceful = await signupTestUser(srv.baseUrl, 'dz-graceful@convoy.local');
    const uLeave = await signupTestUser(srv.baseUrl, 'dz-leave@convoy.local');
    const uNormal = await signupTestUser(srv.baseUrl, 'dz-normal@convoy.local');
    const uNoLoc = await signupTestUser(srv.baseUrl, 'dz-noloc@convoy.local');

    const trip = await createTrip(srv.baseUrl, uGraceful.token, 'Graceful Test Trip');
    for (const u of [uLeave, uNormal, uNoLoc]) {
      const joinRes = await fetch(`${srv.baseUrl}/api/trips/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}` },
        body: JSON.stringify({ joinCode: trip.joinCode }),
      });
      assert.equal(joinRes.status, 200);
    }

    const sGraceful = await connectSocket(srv.baseUrl, uGraceful.token);
    const sLeave = await connectSocket(srv.baseUrl, uLeave.token);
    const sNormal = await connectSocket(srv.baseUrl, uNormal.token);
    const sNoLoc = await connectSocket(srv.baseUrl, uNoLoc.token);

    for (const s of [sGraceful, sLeave, sNormal, sNoLoc]) {
      await emitWithAck(s, REALTIME_EVENTS.TRIP_JOIN, { tripId: trip.id });
    }
    for (const s of [sGraceful, sLeave, sNormal]) {
      await emitWithAck(s, REALTIME_EVENTS.LOCATION_UPDATE, {
        tripId: trip.id,
        lat: 36.2704,
        lng: -121.8081,
        timestamp: new Date().toISOString(),
      });
    }

    // 1. Graceful flag sent before abrupt transport drop.
    await emitWithAck(sGraceful, REALTIME_EVENTS.TRIP_GRACEFUL_DISCONNECT, { tripId: trip.id });
    terminateUnderlyingTransport(sGraceful);

    // 2. Explicit room leave before abrupt transport drop.
    await emitWithAck(sLeave, REALTIME_EVENTS.TRIP_LEAVE_ROOM, { tripId: trip.id });
    terminateUnderlyingTransport(sLeave);

    // 3. Normal client disconnect (client namespace disconnect).
    sNormal.disconnect();

    // 4. Abrupt drop with no prior location update.
    terminateUnderlyingTransport(sNoLoc);

    await new Promise((r) => setTimeout(r, 300));
    assert.equal(
      srv.deadZoneRepo.dropoutEvents.length,
      startCount,
      'None of the graceful/no-location disconnects should log candidate dropout events',
    );
  });
});

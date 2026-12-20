import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { buildSegmentCellFromPoint } from '../deadzone/geohash.ts';
import { runDeadZoneValidationJob } from '../deadzone/validationJob.ts';
import {
  WarningCooldownTracker,
  computeBearingDegrees,
  estimateHeadingFromHistory,
  getUpcomingSegmentGeohashes,
  projectPoint,
} from '../deadzone/warningEngine.ts';
import { REALTIME_EVENTS, type DeadZoneWarningPayload } from '../realtime/events.ts';
import {
  InMemoryDeadZoneRepository,
  signupTestUser,
  startTestServer,
  type TestServerHandle,
} from './testHelpers.ts';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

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

describe('Dead-zone validation job (promotion & demotion)', () => {
  it('promotes only after distinct independent trips meet threshold within rolling window', async () => {
    const repo = new InMemoryDeadZoneRepository();
    const cell = buildSegmentCellFromPoint(36.1612, -121.6716, 6);
    const segment = await repo.upsertSegment(cell);
    const now = new Date('2026-12-19T12:00:00Z');
    const tripA = crypto.randomUUID();
    const tripB = crypto.randomUUID();
    const tripC = crypto.randomUUID();
    const user = crypto.randomUUID();

    // Same noisy trip reporting 5 times counts as ONLY 1 independent trip.
    for (let i = 0; i < 5; i += 1) {
      await repo.logCandidateDropout({
        segmentId: segment.id,
        geohash: cell.geohash,
        tripId: tripA,
        userId: user,
        lat: cell.centerLat,
        lng: cell.centerLng,
        lastLocationAt: now,
        disconnectReason: 'ping timeout',
        occurredAt: new Date(now.getTime() - i * 60_000),
      });
    }

    let summary = await runDeadZoneValidationJob(repo, {
      confirmationThreshold: 3,
      rollingWindowDays: 90,
      demotionWindowDays: 180,
      now,
    });
    assert.equal(summary.promotedCount, 0);
    assert.equal((await repo.getSegmentByGeohash(cell.geohash))?.isConfirmed, false);
    assert.equal((await repo.getSegmentByGeohash(cell.geohash))?.distinctTripCount, 1);

    // Add 1 more recent trip (2 total) + 1 stale trip outside the 90-day window -> still unconfirmed.
    await repo.logCandidateDropout({
      segmentId: segment.id,
      geohash: cell.geohash,
      tripId: tripB,
      userId: user,
      lat: cell.centerLat,
      lng: cell.centerLng,
      lastLocationAt: now,
      disconnectReason: 'transport close',
      occurredAt: new Date(now.getTime() - 10 * MS_PER_DAY),
    });
    await repo.logCandidateDropout({
      segmentId: segment.id,
      geohash: cell.geohash,
      tripId: crypto.randomUUID(),
      userId: user,
      lat: cell.centerLat,
      lng: cell.centerLng,
      lastLocationAt: now,
      disconnectReason: 'transport close',
      occurredAt: new Date(now.getTime() - 120 * MS_PER_DAY),
    });

    summary = await runDeadZoneValidationJob(repo, {
      confirmationThreshold: 3,
      rollingWindowDays: 90,
      demotionWindowDays: 180,
      now,
    });
    assert.equal(summary.promotedCount, 0);
    assert.equal((await repo.getSegmentByGeohash(cell.geohash))?.isConfirmed, false);
    assert.equal((await repo.getSegmentByGeohash(cell.geohash))?.distinctTripCount, 2);

    // Third independent trip inside 90 days promotes segment to isConfirmed: true.
    await repo.logCandidateDropout({
      segmentId: segment.id,
      geohash: cell.geohash,
      tripId: tripC,
      userId: user,
      lat: cell.centerLat,
      lng: cell.centerLng,
      lastLocationAt: now,
      disconnectReason: 'ping timeout',
      occurredAt: new Date(now.getTime() - 2 * MS_PER_DAY),
    });

    summary = await runDeadZoneValidationJob(repo, {
      confirmationThreshold: 3,
      rollingWindowDays: 90,
      demotionWindowDays: 180,
      now,
    });
    assert.equal(summary.promotedCount, 1);
    const updated = await repo.getSegmentByGeohash(cell.geohash);
    assert.equal(updated?.isConfirmed, true);
    assert.equal(updated?.distinctTripCount, 3);
    assert.ok(updated?.confirmedAt);
    assert.ok(repo.dropoutEvents.every((e) => e.validated === true));
  });

  it('retains confirmed segments between 90d and 180d, then demotes after 180d of silence', async () => {
    const repo = new InMemoryDeadZoneRepository();
    const cell = buildSegmentCellFromPoint(36.2, -121.7, 6);
    const segment = await repo.upsertSegment(cell);
    const t0 = new Date('2026-01-01T00:00:00Z');
    const user = crypto.randomUUID();

    for (let i = 0; i < 3; i += 1) {
      await repo.logCandidateDropout({
        segmentId: segment.id,
        geohash: cell.geohash,
        tripId: crypto.randomUUID(),
        userId: user,
        lat: cell.centerLat,
        lng: cell.centerLng,
        lastLocationAt: t0,
        disconnectReason: 'ping timeout',
        occurredAt: t0,
      });
    }

    await runDeadZoneValidationJob(repo, {
      confirmationThreshold: 3,
      rollingWindowDays: 90,
      demotionWindowDays: 180,
      now: t0,
    });
    assert.equal((await repo.getSegmentByGeohash(cell.geohash))?.isConfirmed, true);

    // 120 days later (past 90d rolling window, inside 180d demotion window): stays confirmed.
    const t120 = new Date(t0.getTime() + 120 * MS_PER_DAY);
    const s120 = await runDeadZoneValidationJob(repo, {
      confirmationThreshold: 3,
      rollingWindowDays: 90,
      demotionWindowDays: 180,
      now: t120,
    });
    assert.equal(s120.demotedCount, 0);
    assert.equal(s120.retainedConfirmedCount, 1);
    assert.equal((await repo.getSegmentByGeohash(cell.geohash))?.isConfirmed, true);

    // 181 days later (no new dropout in >180d): demoted back to unconfirmed.
    const t181 = new Date(t0.getTime() + 181 * MS_PER_DAY);
    const s181 = await runDeadZoneValidationJob(repo, {
      confirmationThreshold: 3,
      rollingWindowDays: 90,
      demotionWindowDays: 180,
      now: t181,
    });
    assert.equal(s181.demotedCount, 1);
    const afterDemote = await repo.getSegmentByGeohash(cell.geohash);
    assert.equal(afterDemote?.isConfirmed, false);
    assert.ok(afterDemote?.demotedAt);
  });
});

describe('Heading estimation, forward projection, and warning cooldown', () => {
  it('computes accurate bearings and suppresses stationary GPS drift', () => {
    const start = { lat: 36.2, lng: -121.7, timestamp: new Date('2026-12-19T00:00:00Z') };
    const drift = { lat: 36.20002, lng: -121.70001, timestamp: new Date('2026-12-19T00:00:03Z') };
    const north = { lat: 36.202, lng: -121.7, timestamp: new Date('2026-12-19T00:00:10Z') };
    const east = { lat: 36.2, lng: -121.697, timestamp: new Date('2026-12-19T00:00:10Z') };

    assert.equal(estimateHeadingFromHistory([start]), null);
    assert.equal(estimateHeadingFromHistory([start, drift]), null);

    const headingNorth = estimateHeadingFromHistory([start, north]);
    assert.ok(headingNorth !== null && (headingNorth < 2 || headingNorth > 358));

    const headingEast = computeBearingDegrees(start, east);
    assert.ok(headingEast > 88 && headingEast < 92);
  });

  it('projects upcoming geohashes excluding current cell and applies cooldown', () => {
    const origin = { lat: 36.2, lng: -121.7 };
    const currentCell = buildSegmentCellFromPoint(origin.lat, origin.lng, 6).geohash;
    const upcoming = getUpcomingSegmentGeohashes(origin, 0, 2500, 6, 250);
    assert.ok(upcoming.length >= 2);
    assert.ok(upcoming.every((u) => u.geohash !== currentCell));

    const farPoint = projectPoint(origin, 0, 2500);
    assert.ok(farPoint.lat > origin.lat);

    const cooldown = new WarningCooldownTracker(60_000);
    assert.equal(cooldown.shouldWarn('t1:u1:abc', 1000), true);
    assert.equal(cooldown.shouldWarn('t1:u1:abc', 30_000), false);
    assert.equal(cooldown.shouldWarn('t1:u1:abc', 62_000), true);
  });
});

describe('Live trip dead-zone warnings & REST endpoints', () => {
  let srv: TestServerHandle;

  before(async () => {
    srv = await startTestServer({
      withRealtime: true,
      config: {
        locationMinIntervalMs: 0,
        segmentGeohashPrecision: 6,
        deadZoneWarningLookaheadMeters: 2500,
        deadZoneWarningCooldownMs: 60_000,
        deadZoneIncludeEstimatedWarnings: true,
      },
    });
  });

  after(async () => {
    await srv.close();
  });

  it('warns only the approaching trip room with cooldown and distinguishes confirmed vs estimated', async () => {
    const origin = { lat: 36.2, lng: -121.7 };
    const stepNorth = projectPoint(origin, 0, 250);
    const deadAheadPt = projectPoint(stepNorth, 0, 1500);
    const deadAheadCell = buildSegmentCellFromPoint(deadAheadPt.lat, deadAheadPt.lng, 6);
    const confirmedSeg = await srv.deadZoneRepo.upsertSegment(deadAheadCell);
    confirmedSeg.isConfirmed = true;
    confirmedSeg.distinctTripCount = 4;
    confirmedSeg.lastDropoutAt = new Date('2026-12-18T12:00:00Z');

    const driverA = await signupTestUser(srv.baseUrl, 'warn-a@convoy.local');
    const driverB = await signupTestUser(srv.baseUrl, 'warn-b@convoy.local');
    const otherTripUser = await signupTestUser(srv.baseUrl, 'warn-other@convoy.local');

    const trip1 = await createTrip(srv.baseUrl, driverA.token, 'Warn Trip 1');
    const trip2 = await createTrip(srv.baseUrl, otherTripUser.token, 'Warn Trip 2');

    const joinRes = await fetch(`${srv.baseUrl}/api/trips/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${driverB.token}` },
      body: JSON.stringify({ joinCode: trip1.joinCode }),
    });
    assert.equal(joinRes.status, 200);

    const sA = await connectSocket(srv.baseUrl, driverA.token);
    const sB = await connectSocket(srv.baseUrl, driverB.token);
    const sOther = await connectSocket(srv.baseUrl, otherTripUser.token);

    try {
      await emitWithAck(sA, REALTIME_EVENTS.TRIP_JOIN, { tripId: trip1.id });
      await emitWithAck(sB, REALTIME_EVENTS.TRIP_JOIN, { tripId: trip1.id });
      await emitWithAck(sOther, REALTIME_EVENTS.TRIP_JOIN, { tripId: trip2.id });

      const warningsA: DeadZoneWarningPayload[] = [];
      const warningsB: DeadZoneWarningPayload[] = [];
      const warningsOther: DeadZoneWarningPayload[] = [];

      sA.on(REALTIME_EVENTS.DEADZONE_WARNING, (w: DeadZoneWarningPayload) => warningsA.push(w));
      sB.on(REALTIME_EVENTS.DEADZONE_WARNING, (w: DeadZoneWarningPayload) => warningsB.push(w));
      sOther.on(REALTIME_EVENTS.DEADZONE_WARNING, (w: DeadZoneWarningPayload) => warningsOther.push(w));

      // First ping alone cannot establish heading -> no warning yet.
      await emitWithAck(sA, REALTIME_EVENTS.LOCATION_UPDATE, {
        tripId: trip1.id,
        lat: origin.lat,
        lng: origin.lng,
        timestamp: new Date().toISOString(),
      });
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(warningsA.length, 0);

      // Second ping moving north toward confirmed dead zone -> triggers warning to trip1 room ONLY.
      await emitWithAck(sA, REALTIME_EVENTS.LOCATION_UPDATE, {
        tripId: trip1.id,
        lat: stepNorth.lat,
        lng: stepNorth.lng,
        timestamp: new Date().toISOString(),
      });
      await new Promise((r) => setTimeout(r, 120));

      assert.equal(warningsA.length, 1);
      assert.equal(warningsB.length, 1);
      assert.equal(warningsOther.length, 0, 'Unrelated trip must never receive warnings');
      assert.equal(warningsA[0].status, 'confirmed_dead_zone');
      assert.equal(warningsA[0].isConfirmed, true);
      assert.equal(warningsA[0].geohash, deadAheadCell.geohash);
      assert.equal(warningsA[0].distinctTripCount, 4);

      // Third ping continuing toward the same cell -> suppressed by cooldown.
      const stepFurther = projectPoint(stepNorth, 0, 120);
      await emitWithAck(sA, REALTIME_EVENTS.LOCATION_UPDATE, {
        tripId: trip1.id,
        lat: stepFurther.lat,
        lng: stepFurther.lng,
        timestamp: new Date().toISOString(),
      });
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(warningsA.length, 1, 'Cooldown should suppress duplicate warnings');
    } finally {
      sA.disconnect();
      sB.disconnect();
      sOther.disconnect();
    }
  });

  it('exposes authenticated /api/deadzone/validate and /api/deadzone/segments endpoints', async () => {
    const unauth = await fetch(`${srv.baseUrl}/api/deadzone/validate`, { method: 'POST' });
    assert.equal(unauth.status, 401);

    const user = await signupTestUser(srv.baseUrl, 'dz-api@convoy.local');
    const valRes = await fetch(`${srv.baseUrl}/api/deadzone/validate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.token}` },
    });
    assert.equal(valRes.status, 200);
    const valBody = (await valRes.json()) as { confirmationThreshold: number; rollingWindowDays: number };
    assert.equal(valBody.confirmationThreshold, 3);
    assert.equal(valBody.rollingWindowDays, 90);

    const badQuery = await fetch(`${srv.baseUrl}/api/deadzone/segments?geohashes=INVALID!`, {
      headers: { Authorization: `Bearer ${user.token}` },
    });
    assert.equal(badQuery.status, 400);

    const segCell = buildSegmentCellFromPoint(36.27, -121.8, 6);
    const estSeg = await srv.deadZoneRepo.upsertSegment(segCell);
    await srv.deadZoneRepo.upsertSegmentEstimate({
      segmentId: estSeg.id,
      source: 'opencellid_heuristic',
      classification: 'estimated_dead_zone',
      nearbyTowerCount: 0,
      searchRadiusMeters: 5000,
      nearestTowerDistanceMeters: null,
      confidence: 0.6,
      isConfirmed: false,
    });

    const segRes = await fetch(
      `${srv.baseUrl}/api/deadzone/segments?geohashes=${segCell.geohash}`,
      { headers: { Authorization: `Bearer ${user.token}` } },
    );
    assert.equal(segRes.status, 200);
    const segBody = (await segRes.json()) as {
      segments: Array<{ geohash: string; isConfirmed: boolean; estimateClassification: string }>;
    };
    assert.equal(segBody.segments.length, 1);
    assert.equal(segBody.segments[0].geohash, segCell.geohash);
    assert.equal(segBody.segments[0].isConfirmed, false);
    assert.equal(segBody.segments[0].estimateClassification, 'estimated_dead_zone');
  });
});

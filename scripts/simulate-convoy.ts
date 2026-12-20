/**
 * Simulates two drivers joining the same Convoy trip (plus a third driver in a
 * separate trip to prove room isolation), exchanging live GPS updates,
 * disconnecting one driver to trigger "last seen", and reconnecting to hydrate
 * the trip snapshot from PostgreSQL.
 *
 * Usage:
 *   npm run simulate:convoy
 *   BASE_URL=http://127.0.0.1:3000 npm run simulate:convoy
 */
import { io } from 'socket.io-client';
import {
  REALTIME_EVENTS,
  type AckResponse,
  type LocationUpdatedPayload,
  type MemberOfflinePayload,
  type TripSnapshotPayload,
} from '../src/server/realtime/events.ts';

const BASE_URL = process.env['BASE_URL'] ?? 'http://127.0.0.1:3000';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function signup(email: string, displayName: string) {
  const res = await fetch(`${BASE_URL}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'SimPassword123!', displayName }),
  });
  if (!res.ok) {
    throw new Error(`Signup failed (${res.status}): ${await res.text()}`);
  }
  return (await res.json()) as { token: string; user: { id: string; displayName: string } };
}

async function main() {
  const runId = Date.now();
  console.log(`\nConnecting to Convoy server at ${BASE_URL} ...`);

  const lead = await signup(`sim-lead-${runId}@convoy.local`, 'Lead Car');
  const car2 = await signup(`sim-car2-${runId}@convoy.local`, 'Chase Car');
  const outsider = await signup(`sim-other-${runId}@convoy.local`, 'Other Trip');

  const createRes = await fetch(`${BASE_URL}/api/trips`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${lead.token}` },
    body: JSON.stringify({ name: 'Highway 1 Simulation' }),
  });
  const { trip } = (await createRes.json()) as { trip: { id: string; joinCode: string } };
  console.log(`Created trip ${trip.id} (join code: ${trip.joinCode})`);

  await fetch(`${BASE_URL}/api/trips/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${car2.token}` },
    body: JSON.stringify({ joinCode: trip.joinCode }),
  });

  const otherTripRes = await fetch(`${BASE_URL}/api/trips`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${outsider.token}` },
    body: JSON.stringify({ name: 'Unrelated Trip' }),
  });
  const { trip: otherTrip } = (await otherTripRes.json()) as { trip: { id: string } };

  const leadSocket = io(BASE_URL, { auth: { token: lead.token }, transports: ['websocket'] });
  const car2Socket = io(BASE_URL, { auth: { token: car2.token }, transports: ['websocket'] });
  const otherSocket = io(BASE_URL, { auth: { token: outsider.token }, transports: ['websocket'] });

  await Promise.all([
    new Promise<void>((r) => leadSocket.once('connect', () => r())),
    new Promise<void>((r) => car2Socket.once('connect', () => r())),
    new Promise<void>((r) => otherSocket.once('connect', () => r())),
  ]);

  leadSocket.on(REALTIME_EVENTS.LOCATION_UPDATED, (loc: LocationUpdatedPayload) => {
    console.log(`[Lead received] ${loc.displayName} @ ${loc.lat.toFixed(4)}, ${loc.lng.toFixed(4)} (${loc.timestamp})`);
  });
  leadSocket.on(REALTIME_EVENTS.MEMBER_OFFLINE, (ev: MemberOfflinePayload) => {
    console.log(`[Lead received] ${ev.displayName} went offline — last seen ${ev.lastSeenAt}`);
  });
  otherSocket.on(REALTIME_EVENTS.LOCATION_UPDATED, (loc: LocationUpdatedPayload) => {
    console.error(`[BUG! Unrelated trip leaked] ${loc.displayName}`);
  });

  await leadSocket.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: trip.id });
  await car2Socket.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: trip.id });
  await otherSocket.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: otherTrip.id });

  const ack1 = (await car2Socket.emitWithAck(REALTIME_EVENTS.LOCATION_UPDATE, {
    tripId: trip.id,
    lat: 36.2704,
    lng: -121.8081,
    timestamp: new Date().toISOString(),
  })) as AckResponse;
  console.log('[Car 2 emit #1 ack]', ack1);

  // Immediately spam a second update to demonstrate rate limiting
  const spamAck = (await car2Socket.emitWithAck(REALTIME_EVENTS.LOCATION_UPDATE, {
    tripId: trip.id,
    lat: 36.271,
    lng: -121.809,
    timestamp: new Date().toISOString(),
  })) as AckResponse;
  console.log('[Car 2 immediate spam ack]', spamAck);

  console.log('Disconnecting Chase Car ...');
  car2Socket.disconnect();
  await sleep(600);

  console.log('Reconnecting Chase Car and checking hydrated snapshot ...');
  const car2Reconnected = io(BASE_URL, { auth: { token: car2.token }, transports: ['websocket'] });
  await new Promise<void>((r) => car2Reconnected.once('connect', () => r()));
  const snap = (await car2Reconnected.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, {
    tripId: trip.id,
  })) as AckResponse<TripSnapshotPayload>;
  console.log('[Car 2 reconnect snapshot]', JSON.stringify(snap, null, 2));

  leadSocket.close();
  car2Reconnected.close();
  otherSocket.close();
  console.log('Simulation complete.\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

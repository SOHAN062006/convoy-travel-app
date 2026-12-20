/**
 * Simulates multiple drivers joining live WebRTC voice signaling on the same
 * Convoy trip, exchanging SDP offer/answer/ICE payloads, toggling push-to-talk,
 * hitting the 6-person voice cap with a 7th driver, and disconnecting to verify
 * immediate slot cleanup with no ghost peers.
 *
 * Usage:
 *   npm run simulate:voice
 *   BASE_URL=http://127.0.0.1:3000 npm run simulate:voice
 */
import { io, type Socket } from 'socket.io-client';
import {
  REALTIME_EVENTS,
  type AckResponse,
  type VoiceJoinedPayload,
  type VoicePeerJoinedPayload,
  type VoicePeerLeftPayload,
  type VoicePeerPttPayload,
  type VoiceSignalBroadcastPayload,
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

async function connect(token: string): Promise<Socket> {
  const sock = io(BASE_URL, { auth: { token }, transports: ['websocket'] });
  await new Promise<void>((resolve, reject) => {
    sock.once('connect', () => resolve());
    sock.once('connect_error', reject);
  });
  return sock;
}

async function main() {
  const runId = Date.now();
  console.log(`\nSimulating Stage 3 voice signaling on ${BASE_URL} ...`);

  const lead = await signup(`vsim-lead-${runId}@convoy.local`, 'Lead Car');
  const createRes = await fetch(`${BASE_URL}/api/trips`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${lead.token}` },
    body: JSON.stringify({ name: 'Voice Simulation Convoy' }),
  });
  const { trip } = (await createRes.json()) as { trip: { id: string; joinCode: string } };
  console.log(`Created trip ${trip.id} (join code: ${trip.joinCode})`);

  const drivers = [lead];
  for (let i = 1; i <= 6; i += 1) {
    const d = await signup(`vsim-d${i}-${runId}@convoy.local`, `Car ${i + 1}`);
    await fetch(`${BASE_URL}/api/trips/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${d.token}` },
      body: JSON.stringify({ joinCode: trip.joinCode }),
    });
    drivers.push(d);
  }

  const sockets = await Promise.all(drivers.map((d) => connect(d.token)));

  sockets[0].on(REALTIME_EVENTS.VOICE_PEER_JOINED, (p: VoicePeerJoinedPayload) => {
    console.log(`[Lead] peer joined voice: ${p.displayName}`);
  });
  sockets[0].on(REALTIME_EVENTS.VOICE_PEER_LEFT, (p: VoicePeerLeftPayload) => {
    console.log(`[Lead] peer left voice: ${p.userId} (reason: ${p.reason})`);
  });
  sockets[0].on(REALTIME_EVENTS.VOICE_SIGNAL, (s: VoiceSignalBroadcastPayload) => {
    console.log(`[Lead] received WebRTC ${s.signal.type} from ${s.fromDisplayName}`);
  });
  sockets[0].on(REALTIME_EVENTS.VOICE_PEER_PTT, (p: VoicePeerPttPayload) => {
    console.log(`[Lead] peer ${p.userId} talking=${p.talking}`);
  });

  // First 6 drivers join voice
  for (let i = 0; i < 6; i += 1) {
    const ack = (await sockets[i].emitWithAck(REALTIME_EVENTS.VOICE_JOIN, {
      tripId: trip.id,
    })) as AckResponse<VoiceJoinedPayload>;
    if (!ack.ok) {
      throw new Error(`Expected driver ${i} to join voice: ${JSON.stringify(ack.error)}`);
    }
    if (i === 0) {
      console.log(
        `[ICE config] ${ack.iceServers.length} ICE server group(s), turnConfigured=${ack.turnConfigured}`,
      );
    }
  }

  // Exchange mock WebRTC offer/answer/ICE between Car 2 and Lead Car
  await sockets[1].emitWithAck(REALTIME_EVENTS.VOICE_SIGNAL, {
    tripId: trip.id,
    targetUserId: lead.user.id,
    signal: { type: 'offer', sdp: 'v=0\r\nmock-offer\r\n' },
  });
  await sockets[1].emitWithAck(REALTIME_EVENTS.VOICE_SIGNAL, {
    tripId: trip.id,
    targetUserId: lead.user.id,
    signal: {
      type: 'ice-candidate',
      candidate: { candidate: 'candidate:1 1 UDP 2130706431 192.0.2.10 54400 typ host', sdpMid: '0', sdpMLineIndex: 0 },
    },
  });

  // Push-to-talk toggle
  await sockets[1].emitWithAck(REALTIME_EVENTS.VOICE_PTT, { tripId: trip.id, talking: true });
  await sleep(200);
  await sockets[1].emitWithAck(REALTIME_EVENTS.VOICE_PTT, { tripId: trip.id, talking: false });

  // 7th driver tries to join voice -> rejected with VOICE_FULL
  const fullAck = (await sockets[6].emitWithAck(REALTIME_EVENTS.VOICE_JOIN, {
    tripId: trip.id,
  })) as AckResponse;
  console.log('[7th driver join attempt]', fullAck);

  // Disconnect Car 2 -> frees slot immediately
  console.log('Disconnecting Car 2 ...');
  sockets[1].disconnect();
  await sleep(300);

  // 7th driver retries -> succeeds!
  const retryAck = (await sockets[6].emitWithAck(REALTIME_EVENTS.VOICE_JOIN, {
    tripId: trip.id,
  })) as AckResponse<VoiceJoinedPayload>;
  console.log(
    '[7th driver retry after disconnect]',
    retryAck.ok ? `joined (${retryAck.currentCount}/${retryAck.limit})` : retryAck.error,
  );

  for (const s of sockets) s.close();
  console.log('Voice simulation complete.\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { io as createClient, type Socket } from 'socket.io-client';
import { ConvoyVoiceClient } from '../../client/voiceClient.ts';
import {
  REALTIME_EVENTS,
  type AckResponse,
  type VoiceJoinedPayload,
  type VoicePeerJoinedPayload,
  type VoicePeerLeftPayload,
  type VoicePeerPttPayload,
  type VoiceSignalBroadcastPayload,
} from '../realtime/events.ts';
import { VoiceRoomManager } from '../realtime/voiceRoomManager.ts';
import { signupTestUser, startTestServer } from './testHelpers.ts';

function connectSocket(baseUrl: string, token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createClient(baseUrl, {
      auth: { token },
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
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ name }),
  });
  assert.equal(res.status, 201);
  return ((await res.json()) as { trip: { id: string; joinCode: string } }).trip;
}

async function joinTripHttp(baseUrl: string, token: string, joinCode: string) {
  const res = await fetch(`${baseUrl}/api/trips/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ joinCode }),
  });
  assert.equal(res.status, 200);
}

// --- Pure unit tests for VoiceRoomManager ---

test('VoiceRoomManager enforces 6-person cap per trip and frees slots on leave/disconnect', () => {
  const mgr = new VoiceRoomManager(6);
  const tripA = 'trip-a';
  const tripB = 'trip-b';

  for (let i = 1; i <= 6; i += 1) {
    const res = mgr.join(tripA, {
      userId: `u${i}`,
      displayName: `Driver ${i}`,
      socketId: `s${i}`,
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.currentCount, i);
      assert.equal(res.limit, 6);
    }
  }

  // 7th participant rejected with VOICE_FULL
  const seventh = mgr.join(tripA, {
    userId: 'u7',
    displayName: 'Driver 7',
    socketId: 's7',
  });
  assert.equal(seventh.ok, false);
  if (!seventh.ok) {
    assert.equal(seventh.code, 'VOICE_FULL');
    assert.equal(seventh.currentCount, 6);
    assert.equal(seventh.limit, 6);
  }

  // Cap is scoped strictly per trip: Trip B can still join
  const tripBJoin = mgr.join(tripB, {
    userId: 'u7',
    displayName: 'Driver 7',
    socketId: 's7',
  });
  assert.equal(tripBJoin.ok, true);

  // Disconnecting socket s3 frees slot 3 in Trip A
  const removed = mgr.leaveAllForSocket('s3');
  assert.equal(removed.length, 1);
  assert.equal(removed[0].userId, 'u3');

  const seventhRetry = mgr.join(tripA, {
    userId: 'u7',
    displayName: 'Driver 7',
    socketId: 's7',
  });
  assert.equal(seventhRetry.ok, true);
  if (seventhRetry.ok) {
    assert.equal(seventhRetry.currentCount, 6);
  }
});

test('VoiceRoomManager replaces stale socket on fast reconnect without leaking slots', () => {
  const mgr = new VoiceRoomManager(2);
  mgr.join('trip-1', { userId: 'u1', displayName: 'One', socketId: 'old-sock' });
  mgr.join('trip-1', { userId: 'u2', displayName: 'Two', socketId: 'two-sock' });

  // u1 reconnects from a new socket while room is at 2/2
  const rejoin = mgr.join('trip-1', { userId: 'u1', displayName: 'One', socketId: 'new-sock' });
  assert.equal(rejoin.ok, true);
  if (rejoin.ok) {
    assert.equal(rejoin.replacedSocketId, 'old-sock');
    assert.equal(rejoin.currentCount, 2);
  }

  // Delayed disconnect from old-sock must NOT evict new-sock
  const staleLeave = mgr.leave('trip-1', 'u1', 'old-sock');
  assert.equal(staleLeave.removed, false);
  assert.equal(mgr.isInVoice('trip-1', 'u1', 'new-sock'), true);
});

// --- End-to-end Socket.IO voice signaling tests ---

test('voice:join checks trip membership, returns STUN/TURN iceServers, and relays offer/answer/ICE strictly inside the same trip', async () => {
  const srv = await startTestServer({
    withRealtime: true,
    config: {
      locationMinIntervalMs: 0,
      turnUrls: ['turn:turn.example.com:3478'],
      turnUsername: 'convoy-user',
      turnCredential: 'convoy-pass',
    },
  });
  const sockets: Socket[] = [];
  try {
    const alice = await signupTestUser(srv.baseUrl, 'v-alice@example.com', 'Password123!', 'Alice');
    const bob = await signupTestUser(srv.baseUrl, 'v-bob@example.com', 'Password123!', 'Bob');
    const charlie = await signupTestUser(srv.baseUrl, 'v-charlie@example.com', 'Password123!', 'Charlie');
    const bystander = await signupTestUser(srv.baseUrl, 'v-bystander@example.com', 'Password123!', 'Bystander');

    const tripA = await createTrip(srv.baseUrl, alice.token, 'Trip Alpha');
    await joinTripHttp(srv.baseUrl, bob.token, tripA.joinCode);
    await joinTripHttp(srv.baseUrl, bystander.token, tripA.joinCode);
    const tripB = await createTrip(srv.baseUrl, charlie.token, 'Trip Beta');

    // REST ICE endpoint requires auth and returns configured TURN server
    const unauthIce = await fetch(`${srv.baseUrl}/api/voice/ice-servers`);
    assert.equal(unauthIce.status, 401);

    const authIce = await fetch(`${srv.baseUrl}/api/voice/ice-servers`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    assert.equal(authIce.status, 200);
    const iceBody = (await authIce.json()) as {
      turnConfigured: boolean;
      maxParticipants: number;
      iceServers: Array<{ urls: string | string[]; username?: string }>;
    };
    assert.equal(iceBody.turnConfigured, true);
    assert.equal(iceBody.maxParticipants, 6);
    assert.equal(iceBody.iceServers.length, 2);

    const aliceSock = await connectSocket(srv.baseUrl, alice.token);
    const bobSock = await connectSocket(srv.baseUrl, bob.token);
    const charlieSock = await connectSocket(srv.baseUrl, charlie.token);
    const bystanderSock = await connectSocket(srv.baseUrl, bystander.token);
    sockets.push(aliceSock, bobSock, charlieSock, bystanderSock);

    // Bystander joins trip room (location) but NOT voice
    await bystanderSock.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: tripA.id });

    // Non-member Charlie cannot join Trip Alpha's voice
    const forbidden = (await charlieSock.emitWithAck(REALTIME_EVENTS.VOICE_JOIN, {
      tripId: tripA.id,
    })) as AckResponse;
    assert.equal(forbidden.ok, false);
    if (!forbidden.ok) {
      assert.equal(forbidden.error.code, 'FORBIDDEN');
    }

    // Alice joins voice first
    const aliceJoin = (await aliceSock.emitWithAck(REALTIME_EVENTS.VOICE_JOIN, {
      tripId: tripA.id,
    })) as AckResponse<VoiceJoinedPayload>;
    assert.equal(aliceJoin.ok, true);
    if (aliceJoin.ok) {
      assert.equal(aliceJoin.peers.length, 0);
      assert.equal(aliceJoin.currentCount, 1);
      assert.equal(aliceJoin.turnConfigured, true);
    }

    // Bob joins voice -> Alice receives voice:peer_joined, Bob sees Alice in peers[]
    const peerJoinedPromise = waitForEvent<VoicePeerJoinedPayload>(
      aliceSock,
      REALTIME_EVENTS.VOICE_PEER_JOINED,
    );
    const bobJoin = (await bobSock.emitWithAck(REALTIME_EVENTS.VOICE_JOIN, {
      tripId: tripA.id,
    })) as AckResponse<VoiceJoinedPayload>;
    assert.equal(bobJoin.ok, true);
    if (bobJoin.ok) {
      assert.equal(bobJoin.peers.length, 1);
      assert.equal(bobJoin.peers[0].userId, alice.user.id);
      assert.equal(bobJoin.currentCount, 2);
    }
    const joinedEv = await peerJoinedPromise;
    assert.equal(joinedEv.userId, bob.user.id);

    // Charlie joins voice in Trip Beta
    await charlieSock.emitWithAck(REALTIME_EVENTS.VOICE_JOIN, { tripId: tripB.id });

    let charlieLeaked = false;
    let bystanderLeaked = false;
    charlieSock.on(REALTIME_EVENTS.VOICE_SIGNAL, () => {
      charlieLeaked = true;
    });
    bystanderSock.on(REALTIME_EVENTS.VOICE_SIGNAL, () => {
      bystanderLeaked = true;
    });

    // Cross-trip signaling from Bob (Trip A) to Charlie (Trip B) is rejected
    const crossTrip = (await bobSock.emitWithAck(REALTIME_EVENTS.VOICE_SIGNAL, {
      tripId: tripA.id,
      targetUserId: charlie.user.id,
      signal: { type: 'offer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' },
    })) as AckResponse;
    assert.equal(crossTrip.ok, false);
    if (!crossTrip.ok) {
      assert.equal(crossTrip.error.code, 'FORBIDDEN');
    }

    // Valid offer/answer/ICE relay between Bob and Alice inside Trip Alpha
    const offerPromise = waitForEvent<VoiceSignalBroadcastPayload>(
      aliceSock,
      REALTIME_EVENTS.VOICE_SIGNAL,
    );
    const offerAck = (await bobSock.emitWithAck(REALTIME_EVENTS.VOICE_SIGNAL, {
      tripId: tripA.id,
      targetUserId: alice.user.id,
      signal: { type: 'offer', sdp: 'v=0\r\nfake-offer-sdp\r\n' },
    })) as AckResponse;
    assert.equal(offerAck.ok, true);
    const offer = await offerPromise;
    assert.equal(offer.fromUserId, bob.user.id);
    assert.equal(offer.signal.type, 'offer');

    const answerPromise = waitForEvent<VoiceSignalBroadcastPayload>(
      bobSock,
      REALTIME_EVENTS.VOICE_SIGNAL,
    );
    await aliceSock.emitWithAck(REALTIME_EVENTS.VOICE_SIGNAL, {
      tripId: tripA.id,
      targetUserId: bob.user.id,
      signal: { type: 'answer', sdp: 'v=0\r\nfake-answer-sdp\r\n' },
    });
    const answer = await answerPromise;
    assert.equal(answer.fromUserId, alice.user.id);
    assert.equal(answer.signal.type, 'answer');

    const icePromise = waitForEvent<VoiceSignalBroadcastPayload>(
      aliceSock,
      REALTIME_EVENTS.VOICE_SIGNAL,
    );
    await bobSock.emitWithAck(REALTIME_EVENTS.VOICE_SIGNAL, {
      tripId: tripA.id,
      targetUserId: alice.user.id,
      signal: {
        type: 'ice-candidate',
        candidate: { candidate: 'candidate:1 1 UDP 2130706431 192.0.2.1 54400 typ host', sdpMid: '0', sdpMLineIndex: 0 },
      },
    });
    const ice = await icePromise;
    assert.equal(ice.signal.type, 'ice-candidate');

    // Push-to-talk event reaches voice peer only
    const pttPromise = waitForEvent<VoicePeerPttPayload>(aliceSock, REALTIME_EVENTS.VOICE_PEER_PTT);
    const pttAck = (await bobSock.emitWithAck(REALTIME_EVENTS.VOICE_PTT, {
      tripId: tripA.id,
      talking: true,
    })) as AckResponse;
    assert.equal(pttAck.ok, true);
    const pttEv = await pttPromise;
    assert.equal(pttEv.userId, bob.user.id);
    assert.equal(pttEv.talking, true);

    await new Promise((r) => setTimeout(r, 120));
    assert.equal(charlieLeaked, false);
    assert.equal(bystanderLeaked, false);
  } finally {
    for (const s of sockets) s.close();
    await srv.close();
  }
});

test('6-person voice cap rejects 7th joiner without capping trip membership or location sharing, and disconnect cleans up slot', async () => {
  const srv = await startTestServer({
    withRealtime: true,
    config: { locationMinIntervalMs: 0, voiceMaxParticipants: 6 },
  });
  const sockets: Socket[] = [];
  try {
    const owner = await signupTestUser(srv.baseUrl, 'cap-0@example.com', 'Password123!', 'Driver 0');
    const trip = await createTrip(srv.baseUrl, owner.token, 'Six Voice Max');

    const users = [owner];
    for (let i = 1; i <= 6; i += 1) {
      const u = await signupTestUser(srv.baseUrl, `cap-${i}@example.com`, 'Password123!', `Driver ${i}`);
      await joinTripHttp(srv.baseUrl, u.token, trip.joinCode);
      users.push(u);
    }

    // All 7 drivers connect to the trip
    for (const u of users) {
      const sock = await connectSocket(srv.baseUrl, u.token);
      sockets.push(sock);
      await sock.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: trip.id });
    }

    // First 6 join voice successfully
    for (let i = 0; i < 6; i += 1) {
      const ack = (await sockets[i].emitWithAck(REALTIME_EVENTS.VOICE_JOIN, {
        tripId: trip.id,
      })) as AckResponse<VoiceJoinedPayload>;
      assert.equal(ack.ok, true);
      if (ack.ok) {
        assert.equal(ack.currentCount, i + 1);
      }
    }

    // 7th driver gets clear VOICE_FULL error
    const fullAck = (await sockets[6].emitWithAck(REALTIME_EVENTS.VOICE_JOIN, {
      tripId: trip.id,
    })) as AckResponse;
    assert.equal(fullAck.ok, false);
    if (!fullAck.ok) {
      assert.equal(fullAck.error.code, 'VOICE_FULL');
      assert.equal(fullAck.error.limit, 6);
      assert.equal(fullAck.error.currentCount, 6);
    }

    // 7th driver can STILL emit live location updates!
    const locAck = (await sockets[6].emitWithAck(REALTIME_EVENTS.LOCATION_UPDATE, {
      tripId: trip.id,
      lat: 37.5,
      lng: -122.1,
      timestamp: new Date().toISOString(),
    })) as AckResponse;
    assert.equal(locAck.ok, true);

    // Driver 2 crashes/disconnects -> remaining voice peers receive voice:peer_left and slot frees up
    const peerLeftPromise = waitForEvent<VoicePeerLeftPayload>(
      sockets[0],
      REALTIME_EVENTS.VOICE_PEER_LEFT,
    );
    sockets[2].disconnect();
    const leftEv = await peerLeftPromise;
    assert.equal(leftEv.userId, users[2].user.id);
    assert.equal(leftEv.reason, 'disconnected');

    // Now the 7th driver can join voice cleanly
    const retryAck = (await sockets[6].emitWithAck(REALTIME_EVENTS.VOICE_JOIN, {
      tripId: trip.id,
    })) as AckResponse<VoiceJoinedPayload>;
    assert.equal(retryAck.ok, true);
    if (retryAck.ok) {
      assert.equal(retryAck.currentCount, 6);
    }
  } finally {
    for (const s of sockets) s.close();
    await srv.close();
  }
});

test('ConvoyVoiceClient keeps audio track muted by default and toggles only during push-to-talk', async () => {
  const track = {
    enabled: true, // intentionally starts enabled to verify joinVoice forces mute
    stopped: false,
    stop() {
      this.stopped = true;
    },
  };
  const fakeStream = {
    getAudioTracks: () => [track],
    getTracks: () => [track],
  } as unknown as MediaStream;

  const emitted: Array<{ event: string; payload: unknown }> = [];
  const fakeSocket = {
    emit(event: string, payload: unknown) {
      emitted.push({ event, payload });
    },
    async emitWithAck(event: string, payload: unknown) {
      emitted.push({ event, payload });
      if (event === REALTIME_EVENTS.VOICE_JOIN) {
        return {
          ok: true,
          tripId: 'trip-1',
          peers: [],
          iceServers: [],
          turnConfigured: false,
          currentCount: 1,
          limit: 6,
        };
      }
      return { ok: true };
    },
    on() {},
    off() {},
  } as unknown as Socket;

  const client = new ConvoyVoiceClient({
    socket: fakeSocket,
    tripId: 'trip-1',
    acquireMicrophone: async () => fakeStream,
  });

  await client.joinVoice();
  assert.equal(track.enabled, false);
  assert.equal(client.isTalking(), false);

  client.startTalking();
  assert.equal(track.enabled, true);
  assert.equal(client.isTalking(), true);

  client.stopTalking();
  assert.equal(track.enabled, false);
  assert.equal(client.isTalking(), false);

  await client.leaveVoice();
  assert.equal(track.stopped, true);
  assert.equal(client.isJoined(), false);
});

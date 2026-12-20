import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { io as createClient, type Socket } from 'socket.io-client';
import { VoicePanel } from '../../components/VoicePanel.tsx';
import {
  SpeakingActivityTracker,
  appendChatMessage,
  classifyMicrophoneError,
  computeAudioRms,
  createInitialPttState,
  deriveVoiceViewState,
  isVoiceRoomFull,
  pressPushToTalk,
  releasePushToTalk,
  setPttJoined,
  type TripChatMessage,
} from '../../lib/tripVoice.ts';
import {
  REALTIME_EVENTS,
  type AckResponse,
  type ChatMessagePayload,
  type VoiceRoomStatusPayload,
} from '../realtime/events.ts';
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

describe('Frontend Stage 3 — Push-to-Talk & Voice Activity Logic', () => {
  it('handles push-to-talk mute/unmute state transitions safely', () => {
    let state = createInitialPttState();
    assert.deepEqual(state, { joined: false, transmitting: false, muted: true });

    // Cannot unmute before joining voice
    state = pressPushToTalk(state);
    assert.deepEqual(state, { joined: false, transmitting: false, muted: true });

    // Joining voice keeps microphone muted by default
    state = setPttJoined(state, true);
    assert.deepEqual(state, { joined: true, transmitting: false, muted: true });

    // Pressing & holding unmutes
    state = pressPushToTalk(state);
    assert.deepEqual(state, { joined: true, transmitting: true, muted: false });

    // Double press is idempotent
    const sameRef = pressPushToTalk(state);
    assert.equal(sameRef, state);

    // Releasing mutes immediately
    state = releasePushToTalk(state);
    assert.deepEqual(state, { joined: true, transmitting: false, muted: true });

    // Leaving while talking resets to disconnected & muted
    state = pressPushToTalk(state);
    state = setPttJoined(state, false);
    assert.deepEqual(state, { joined: false, transmitting: false, muted: true });
  });

  it('detects speaking strictly from actual audio RMS energy with hold hysteresis', () => {
    const silence = new Float32Array(256).fill(0);
    const quietHum = new Float32Array(256).fill(0.01);
    const speech = new Float32Array(256).fill(0.12);

    assert.equal(computeAudioRms(silence), 0);
    assert.ok(computeAudioRms(quietHum) < 0.035);
    assert.ok(computeAudioRms(speech) > 0.035);

    const tracker = new SpeakingActivityTracker(0.035, 240);

    // Holding PTT in silence must NOT show as speaking
    assert.equal(tracker.update(computeAudioRms(silence), 100, true), false);
    assert.equal(tracker.update(computeAudioRms(quietHum), 200, true), false);

    // Real audio energy triggers speaking indicator
    assert.equal(tracker.update(computeAudioRms(speech), 300, true), true);

    // Brief syllable pause stays active inside hold window
    assert.equal(tracker.update(computeAudioRms(silence), 480, true), true);

    // Sustained silence after hold window clears speaking indicator
    assert.equal(tracker.update(computeAudioRms(silence), 600, true), false);

    // Disabling (e.g. PTT released) resets immediately even with loud residual input
    assert.equal(tracker.update(computeAudioRms(speech), 700, true), true);
    assert.equal(tracker.update(computeAudioRms(speech), 720, false), false);
  });

  it('derives and renders the "Voice full (6/6)" UI state accurately', () => {
    const fullRoom = {
      currentCount: 6,
      limit: 6,
      participantUserIds: ['u1', 'u2', 'u3', 'u4', 'u5', 'u6'],
    };

    assert.equal(isVoiceRoomFull(fullRoom, 'u7', false), true);
    // An existing voice participant is NOT blocked by the cap
    assert.equal(isVoiceRoomFull(fullRoom, 'u3', true), false);
    assert.equal(isVoiceRoomFull(fullRoom, 'u3', false), false);

    const view = deriveVoiceViewState({
      phase: 'full',
      roomStatus: fullRoom,
      currentUserId: 'u7',
      errorMessage: null,
    });
    assert.equal(view.mode, 'full');
    assert.equal(view.capacityLabel, 'Voice full (6/6)');
    assert.equal(view.canJoin, false);
    assert.equal(view.showChatFallbackNotice, true);

    const html = renderToStaticMarkup(
      React.createElement(VoicePanel, {
        phase: 'full',
        roomStatus: fullRoom,
        currentUserId: 'u7',
        errorMessage: null,
        ptt: createInitialPttState(),
        localSpeaking: false,
        localLevel: 0,
        peers: [],
        remoteStreams: [],
        connectionReady: true,
        onJoinVoice: () => {},
        onLeaveVoice: () => {},
        onStartTalking: () => {},
        onStopTalking: () => {},
      }),
    );

    assert.match(html, /Voice full \(6\/6\)/);
    assert.match(html, /data-voice-mode="full"/);
    assert.match(html, /disabled=""/);
    assert.match(html, /trip chat/i);
  });

  it('renders Push-to-Talk muted and transmitting states cleanly', () => {
    const baseProps = {
      phase: 'connected' as const,
      roomStatus: { currentCount: 2, limit: 6, participantUserIds: ['u1', 'u2'] },
      currentUserId: 'u1',
      errorMessage: null,
      localLevel: 0,
      peers: [],
      remoteStreams: [],
      connectionReady: true,
      onJoinVoice: () => {},
      onLeaveVoice: () => {},
      onStartTalking: () => {},
      onStopTalking: () => {},
    };

    const mutedHtml = renderToStaticMarkup(
      React.createElement(VoicePanel, {
        ...baseProps,
        ptt: { joined: true, transmitting: false, muted: true },
        localSpeaking: false,
      }),
    );
    assert.match(mutedHtml, /Hold to talk/);
    assert.match(mutedHtml, /aria-pressed="false"/);
    assert.match(mutedHtml, /Muted/);

    const liveHtml = renderToStaticMarkup(
      React.createElement(VoicePanel, {
        ...baseProps,
        ptt: { joined: true, transmitting: true, muted: false },
        localSpeaking: true,
        localLevel: 0.7,
      }),
    );
    assert.match(liveHtml, /Release to mute/);
    assert.match(liveHtml, /aria-pressed="true"/);
    assert.match(liveHtml, /You talking/);
  });

  it('deduplicates chat messages idempotently and classifies mic errors clearly', () => {
    const msg: TripChatMessage = {
      id: 'm-1',
      tripId: 't-1',
      userId: 'u-1',
      displayName: 'Lead',
      text: 'Fuel stop ahead',
      createdAt: '2026-12-20T12:00:00.000Z',
    };
    const once = appendChatMessage([], msg);
    const twice = appendChatMessage(once, msg);
    assert.equal(twice.length, 1);

    const denied = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    assert.match(classifyMicrophoneError(denied), /permission denied/i);

    const missing = Object.assign(new Error('No device'), { name: 'NotFoundError' });
    assert.match(classifyMicrophoneError(missing), /No microphone/i);
  });
});

describe('Frontend Stage 3 — Realtime Trip Chat & Voice Status Integration', () => {
  it('scopes chat messages strictly to the trip room and broadcasts voice:room_status', async () => {
    const ctx = await startTestServer({ withRealtime: true });
    let sockA: Socket | null = null;
    let sockB: Socket | null = null;
    let sockOther: Socket | null = null;

    try {
      const userA = await signupTestUser(ctx.baseUrl, 'chat-a@convoy.test', 'Pass1234!', 'Lead');
      const userB = await signupTestUser(ctx.baseUrl, 'chat-b@convoy.test', 'Pass1234!', 'Scout');
      const userC = await signupTestUser(ctx.baseUrl, 'chat-c@convoy.test', 'Pass1234!', 'Other');

      const tripRes = await fetch(`${ctx.baseUrl}/api/trips`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
        body: JSON.stringify({ name: 'Chat Test Trip' }),
      });
      const trip = ((await tripRes.json()) as { trip: { id: string; joinCode: string } }).trip;

      await fetch(`${ctx.baseUrl}/api/trips/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userB.token}` },
        body: JSON.stringify({ joinCode: trip.joinCode }),
      });

      const otherTripRes = await fetch(`${ctx.baseUrl}/api/trips`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userC.token}` },
        body: JSON.stringify({ name: 'Separate Trip' }),
      });
      const otherTrip = ((await otherTripRes.json()) as { trip: { id: string } }).trip;

      sockA = await connectSocket(ctx.baseUrl, userA.token);
      sockB = await connectSocket(ctx.baseUrl, userB.token);
      sockOther = await connectSocket(ctx.baseUrl, userC.token);

      await sockA.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: trip.id });
      await sockB.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: trip.id });
      await sockOther.emitWithAck(REALTIME_EVENTS.TRIP_JOIN, { tripId: otherTrip.id });

      let leakedToOtherTrip = false;
      sockOther.on(REALTIME_EVENTS.CHAT_MESSAGE, () => {
        leakedToOtherTrip = true;
      });

      const chatPromiseB = waitForEvent<ChatMessagePayload>(sockB, REALTIME_EVENTS.CHAT_MESSAGE);
      const sendAck = (await sockA.emitWithAck(REALTIME_EVENTS.CHAT_SEND, {
        tripId: trip.id,
        text: 'Pulling over at mile marker 12',
        clientMessageId: 'cid-123',
      })) as AckResponse<{ message: ChatMessagePayload }>;

      assert.equal(sendAck.ok, true);
      const receivedB = await chatPromiseB;
      assert.equal(receivedB.id, 'cid-123');
      assert.equal(receivedB.text, 'Pulling over at mile marker 12');
      assert.equal(receivedB.displayName, 'Lead');

      // Empty message rejected cleanly
      const emptyAck = (await sockA.emitWithAck(REALTIME_EVENTS.CHAT_SEND, {
        tripId: trip.id,
        text: '   ',
      })) as AckResponse;
      assert.equal(emptyAck.ok, false);

      // Voice room occupancy broadcasts to trip members even before they join voice
      const statusPromiseB = waitForEvent<VoiceRoomStatusPayload>(
        sockB,
        REALTIME_EVENTS.VOICE_ROOM_STATUS,
      );
      await sockA.emitWithAck(REALTIME_EVENTS.VOICE_JOIN, { tripId: trip.id });
      const statusOnJoin = await statusPromiseB;
      assert.equal(statusOnJoin.currentCount, 1);
      assert.equal(statusOnJoin.limit, 6);
      assert.deepEqual(statusOnJoin.participantUserIds, [userA.user.id]);

      const leaveStatusPromiseB = waitForEvent<VoiceRoomStatusPayload>(
        sockB,
        REALTIME_EVENTS.VOICE_ROOM_STATUS,
      );
      await sockA.emitWithAck(REALTIME_EVENTS.VOICE_LEAVE, { tripId: trip.id });
      const statusOnLeave = await leaveStatusPromiseB;
      assert.equal(statusOnLeave.currentCount, 0);
      assert.deepEqual(statusOnLeave.participantUserIds, []);

      assert.equal(leakedToOtherTrip, false);
    } finally {
      sockA?.disconnect();
      sockB?.disconnect();
      sockOther?.disconnect();
      await ctx.close();
    }
  });
});

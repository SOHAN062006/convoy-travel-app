import type { Socket } from 'socket.io-client';
import {
  REALTIME_EVENTS,
  type AckResponse,
  type VoiceJoinedPayload,
  type VoicePeerJoinedPayload,
  type VoicePeerLeftPayload,
  type VoicePeerPttPayload,
  type VoiceSignalBroadcastPayload,
} from '../server/realtime/events.ts';
import type { VoicePeerView } from '../server/realtime/voiceRoomManager.ts';

export interface VoiceClientCallbacks {
  onLocalStream?: (stream: MediaStream | null) => void;
  onPeerJoined?: (peer: VoicePeerView) => void;
  onPeerLeft?: (userId: string, reason: string) => void;
  onPeerStream?: (userId: string, stream: MediaStream) => void;
  onPeerTalkingChange?: (userId: string, talking: boolean) => void;
  onPeerConnectionStateChange?: (userId: string, state: RTCPeerConnectionState) => void;
  onError?: (code: string, message: string) => void;
}

export interface VoiceClientOptions {
  socket: Socket;
  tripId: string;
  callbacks?: VoiceClientCallbacks;
  /** Override for testing or custom audio constraints. */
  acquireMicrophone?: () => Promise<MediaStream>;
  /** Override for testing without a browser WebRTC global. */
  createPeerConnection?: (config: RTCConfiguration) => RTCPeerConnection;
}

/**
 * Framework-agnostic WebRTC mesh + Push-to-Talk client for Convoy trips.
 *
 * - Microphone track starts muted/disabled (`enabled = false`) on join.
 * - Audio is transmitted ONLY while `startTalking()` is held; `stopTalking()`
 *   immediately mutes the track again.
 * - Establishes a direct mesh peer connection to every other participant in
 *   voice (capped at 6 by the server) and tears down connections cleanly when
 *   peers leave or disconnect so no ghost peers remain.
 */
export class ConvoyVoiceClient {
  private readonly socket: Socket;
  private readonly tripId: string;
  private readonly callbacks: VoiceClientCallbacks;
  private readonly acquireMicrophone: () => Promise<MediaStream>;
  private readonly createPeerConnection: (config: RTCConfiguration) => RTCPeerConnection;

  private readonly peers = new Map<string, RTCPeerConnection>();
  private readonly pendingIceCandidates = new Map<string, RTCIceCandidateInit[]>();
  private localStream: MediaStream | null = null;
  private iceServers: RTCIceServer[] = [];
  private joined = false;
  private talking = false;

  constructor(options: VoiceClientOptions) {
    this.socket = options.socket;
    this.tripId = options.tripId;
    this.callbacks = options.callbacks ?? {};
    this.acquireMicrophone =
      options.acquireMicrophone ??
      (() =>
        navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        }));
    this.createPeerConnection =
      options.createPeerConnection ?? ((cfg) => new RTCPeerConnection(cfg));
  }

  isJoined(): boolean {
    return this.joined;
  }

  isTalking(): boolean {
    return this.talking;
  }

  getActivePeerIds(): string[] {
    return Array.from(this.peers.keys());
  }

  async joinVoice(): Promise<VoiceJoinedPayload> {
    if (this.joined) {
      throw new Error('Already joined voice for this trip.');
    }

    const stream = await this.acquireMicrophone();
    // Push-to-talk default: ALWAYS start with microphone track muted/disabled.
    for (const track of stream.getAudioTracks()) {
      track.enabled = false;
    }
    this.localStream = stream;
    this.talking = false;

    const ack = (await this.socket.emitWithAck(REALTIME_EVENTS.VOICE_JOIN, {
      tripId: this.tripId,
    })) as AckResponse<VoiceJoinedPayload>;

    if (!ack.ok) {
      this.stopLocalMedia();
      this.callbacks.onError?.(ack.error.code, ack.error.message);
      throw new Error(`${ack.error.code}: ${ack.error.message}`);
    }

    this.iceServers = ack.iceServers;
    this.joined = true;
    this.bindSocketListeners();
    this.callbacks.onLocalStream?.(stream);

    // Mesh topology: joining client creates offers to every peer already in voice.
    for (const peer of ack.peers) {
      this.callbacks.onPeerJoined?.(peer);
      await this.initiateOfferToPeer(peer.userId);
    }

    return {
      tripId: ack.tripId,
      peers: ack.peers,
      iceServers: ack.iceServers,
      turnConfigured: ack.turnConfigured,
      currentCount: ack.currentCount,
      limit: ack.limit,
    };
  }

  /** Enable microphone transmission while the user holds the talk button. */
  startTalking(): void {
    if (!this.joined || !this.localStream || this.talking) {
      return;
    }
    for (const track of this.localStream.getAudioTracks()) {
      track.enabled = true;
    }
    this.talking = true;
    this.socket.emit(REALTIME_EVENTS.VOICE_PTT, { tripId: this.tripId, talking: true });
  }

  /** Disable microphone transmission immediately when the talk button is released. */
  stopTalking(): void {
    if (!this.localStream || !this.talking) {
      return;
    }
    for (const track of this.localStream.getAudioTracks()) {
      track.enabled = false;
    }
    this.talking = false;
    if (this.joined) {
      this.socket.emit(REALTIME_EVENTS.VOICE_PTT, { tripId: this.tripId, talking: false });
    }
  }

  async leaveVoice(): Promise<void> {
    if (!this.joined) {
      this.stopLocalMedia();
      return;
    }

    this.stopTalking();
    this.unbindSocketListeners();
    this.joined = false;

    for (const peerId of Array.from(this.peers.keys())) {
      this.teardownPeer(peerId);
    }
    this.pendingIceCandidates.clear();
    this.stopLocalMedia();

    if (this.socket.connected) {
      try {
        await this.socket.emitWithAck(REALTIME_EVENTS.VOICE_LEAVE, { tripId: this.tripId });
      } catch {
        // Socket may close mid-teardown when navigating away; local cleanup is already complete.
      }
    }
  }

  private getOrCreatePeer(peerUserId: string): RTCPeerConnection {
    const existing = this.peers.get(peerUserId);
    if (existing) {
      return existing;
    }

    const pc = this.createPeerConnection({ iceServers: this.iceServers });
    this.peers.set(peerUserId, pc);

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }

    pc.onicecandidate = (event) => {
      if (!event.candidate || !this.joined) {
        return;
      }
      this.socket.emit(REALTIME_EVENTS.VOICE_SIGNAL, {
        tripId: this.tripId,
        targetUserId: peerUserId,
        signal: {
          type: 'ice-candidate',
          candidate: {
            candidate: event.candidate.candidate,
            sdpMid: event.candidate.sdpMid,
            sdpMLineIndex: event.candidate.sdpMLineIndex,
            usernameFragment: event.candidate.usernameFragment ?? null,
          },
        },
      });
    };

    pc.ontrack = (event) => {
      const remoteStream =
        event.streams?.[0] ?? (typeof MediaStream !== 'undefined' ? new MediaStream([event.track]) : null);
      if (remoteStream) {
        this.callbacks.onPeerStream?.(peerUserId, remoteStream);
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      this.callbacks.onPeerConnectionStateChange?.(peerUserId, state);
      if (state === 'failed' || state === 'closed') {
        this.teardownPeer(peerUserId);
      }
    };

    return pc;
  }

  private async initiateOfferToPeer(peerUserId: string): Promise<void> {
    const pc = this.getOrCreatePeer(peerUserId);
    const offer = await pc.createOffer({ offerToReceiveAudio: true });
    await pc.setLocalDescription(offer);

    this.socket.emit(REALTIME_EVENTS.VOICE_SIGNAL, {
      tripId: this.tripId,
      targetUserId: peerUserId,
      signal: {
        type: 'offer',
        sdp: offer.sdp ?? '',
      },
    });
  }

  private teardownPeer(peerUserId: string): void {
    this.pendingIceCandidates.delete(peerUserId);
    const pc = this.peers.get(peerUserId);
    if (!pc) {
      return;
    }
    this.peers.delete(peerUserId);
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.onconnectionstatechange = null;
    pc.close();
  }

  private stopLocalMedia(): void {
    if (!this.localStream) {
      return;
    }
    for (const track of this.localStream.getTracks()) {
      track.stop();
    }
    this.localStream = null;
    this.callbacks.onLocalStream?.(null);
  }

  private readonly handlePeerJoined = (payload: VoicePeerJoinedPayload): void => {
    if (payload.tripId !== this.tripId) {
      return;
    }
    this.callbacks.onPeerJoined?.({
      userId: payload.userId,
      displayName: payload.displayName,
      joinedAt: payload.joinedAt,
      talking: payload.talking,
    });
    // The newcomer initiates the WebRTC offer; existing peers wait to answer.
  };

  private readonly handlePeerLeft = (payload: VoicePeerLeftPayload): void => {
    if (payload.tripId !== this.tripId) {
      return;
    }
    this.teardownPeer(payload.userId);
    this.callbacks.onPeerLeft?.(payload.userId, payload.reason);
  };

  private readonly handlePeerPtt = (payload: VoicePeerPttPayload): void => {
    if (payload.tripId !== this.tripId) {
      return;
    }
    this.callbacks.onPeerTalkingChange?.(payload.userId, payload.talking);
  };

  private readonly handleSignal = async (payload: VoiceSignalBroadcastPayload): Promise<void> => {
    if (payload.tripId !== this.tripId || !this.joined) {
      return;
    }

    const { fromUserId, signal } = payload;

    try {
      if (signal.type === 'offer') {
        const pc = this.getOrCreatePeer(fromUserId);
        await pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
        await this.flushPendingIceCandidates(fromUserId, pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.socket.emit(REALTIME_EVENTS.VOICE_SIGNAL, {
          tripId: this.tripId,
          targetUserId: fromUserId,
          signal: { type: 'answer', sdp: answer.sdp ?? '' },
        });
        return;
      }

      if (signal.type === 'answer') {
        const pc = this.peers.get(fromUserId);
        if (!pc) {
          return;
        }
        await pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
        await this.flushPendingIceCandidates(fromUserId, pc);
        return;
      }

      if (signal.type === 'ice-candidate') {
        const pc = this.peers.get(fromUserId);
        if (!pc || !pc.remoteDescription) {
          const queue = this.pendingIceCandidates.get(fromUserId) ?? [];
          if (queue.length < 64) {
            queue.push(signal.candidate);
            this.pendingIceCandidates.set(fromUserId, queue);
          }
          return;
        }
        await pc.addIceCandidate(signal.candidate);
      }
    } catch (error) {
      this.callbacks.onError?.(
        'SIGNAL_ERROR',
        error instanceof Error ? error.message : 'Failed to handle WebRTC signal.',
      );
    }
  };

  private async flushPendingIceCandidates(
    peerUserId: string,
    pc: RTCPeerConnection,
  ): Promise<void> {
    const queue = this.pendingIceCandidates.get(peerUserId);
    if (!queue || queue.length === 0) {
      return;
    }
    this.pendingIceCandidates.delete(peerUserId);
    for (const candidate of queue) {
      try {
        await pc.addIceCandidate(candidate);
      } catch {
        // Ignore stale candidates superseded during renegotiation/teardown.
      }
    }
  }

  private bindSocketListeners(): void {
    this.socket.on(REALTIME_EVENTS.VOICE_PEER_JOINED, this.handlePeerJoined);
    this.socket.on(REALTIME_EVENTS.VOICE_PEER_LEFT, this.handlePeerLeft);
    this.socket.on(REALTIME_EVENTS.VOICE_PEER_PTT, this.handlePeerPtt);
    this.socket.on(REALTIME_EVENTS.VOICE_SIGNAL, this.handleSignal);
  }

  private unbindSocketListeners(): void {
    this.socket.off(REALTIME_EVENTS.VOICE_PEER_JOINED, this.handlePeerJoined);
    this.socket.off(REALTIME_EVENTS.VOICE_PEER_LEFT, this.handlePeerLeft);
    this.socket.off(REALTIME_EVENTS.VOICE_PEER_PTT, this.handlePeerPtt);
    this.socket.off(REALTIME_EVENTS.VOICE_SIGNAL, this.handleSignal);
  }
}

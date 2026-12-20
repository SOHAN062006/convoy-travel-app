import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { getSocketUrl } from './frontendEnv.ts';
import {
  applyLocationUpdate,
  applyMemberLeft,
  applyMemberOffline,
  applyMemberOnline,
  hydrateFromSnapshot,
  type LocationUpdatedEvent,
  type MemberLeftEvent,
  type MemberOfflineEvent,
  type MemberOnlineEvent,
  type TripMemberPresence,
} from './tripPresence.ts';
import {
  appendChatMessage,
  createInitialVoiceRoomStatus,
  type TripChatMessage,
  type VoiceRoomStatus,
} from './tripVoice.ts';

export type SocketConnectionState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'error';

interface AckErrorPayload {
  code?: string;
  message?: string;
  retryAfterMs?: number;
}

interface SnapshotAckResponse {
  ok: boolean;
  tripId?: string;
  members?: TripMemberPresence[];
  error?: AckErrorPayload;
}

interface LocationAckResponse {
  ok: boolean;
  timestamp?: string;
  error?: AckErrorPayload;
}

interface ChatSendAckResponse {
  ok: boolean;
  message?: TripChatMessage;
  error?: AckErrorPayload;
}

export interface UseTripSocketOptions {
  tripId: string;
  enabled: boolean;
  currentUser: { id: string; displayName: string } | null;
}

export interface EmitLocationResult {
  ok: boolean;
  errorMessage?: string;
  rateLimited?: boolean;
}

export interface SendChatResult {
  ok: boolean;
  errorMessage?: string;
}

export function useTripSocket({ tripId, enabled, currentUser }: UseTripSocketOptions) {
  const [members, setMembers] = useState<TripMemberPresence[]>([]);
  const [voiceRoomStatus, setVoiceRoomStatus] = useState<VoiceRoomStatus>(() =>
    createInitialVoiceRoomStatus(),
  );
  const [chatMessages, setChatMessages] = useState<TripChatMessage[]>([]);
  const [connectionState, setConnectionState] = useState<SocketConnectionState>(
    enabled ? 'connecting' : 'disconnected',
  );
  const [socketError, setSocketError] = useState<string | null>(null);
  const [tripEnded, setTripEnded] = useState(false);
  const [snapshotLoaded, setSnapshotLoaded] = useState(false);
  const [removedFromTrip, setRemovedFromTrip] = useState(false);

  const socketRef = useRef<Socket | null>(null);
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;

  useEffect(() => {
    if (!enabled || !tripId) {
      setConnectionState('disconnected');
      return;
    }

    let unmounted = false;
    setConnectionState('connecting');
    setSocketError(null);
    setSnapshotLoaded(false);
    setTripEnded(false);
    setRemovedFromTrip(false);
    setVoiceRoomStatus(createInitialVoiceRoomStatus());
    setChatMessages([]);

    const url = getSocketUrl();
    // Uses the existing httpOnly cookie session automatically via withCredentials: true
    // (no auth token ever read from or written to localStorage).
    const socket = io(url || undefined, {
      path: '/socket.io',
      withCredentials: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10_000,
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    const joinRoomAndRequestSnapshot = () => {
      if (unmounted) return;
      socket.emit('trip:join', { tripId }, (ack?: SnapshotAckResponse) => {
        if (unmounted) return;
        if (!ack) return;
        if (!ack.ok) {
          setSocketError(ack.error?.message ?? 'Could not join trip room.');
          setSnapshotLoaded(true);
          return;
        }
        if (Array.isArray(ack.members)) {
          setMembers(hydrateFromSnapshot(ack.members));
          setSnapshotLoaded(true);
          setSocketError(null);
        }
      });
    };

    const onConnect = () => {
      if (unmounted) return;
      setConnectionState('connected');
      setSocketError(null);
      joinRoomAndRequestSnapshot();
    };

    const onDisconnect = (reason: string) => {
      if (unmounted) return;
      if (reason === 'io client disconnect') {
        setConnectionState('disconnected');
      } else {
        setConnectionState('reconnecting');
      }
    };

    const onReconnectAttempt = () => {
      if (unmounted) return;
      setConnectionState('reconnecting');
    };

    const onConnectError = (err: Error) => {
      if (unmounted) return;
      setConnectionState('error');
      setSocketError(
        err.message?.includes('UNAUTHORIZED')
          ? 'Session expired. Please sign in again to reconnect.'
          : 'Unable to reach live updates. Retrying automatically…',
      );
    };

    const onTripSnapshot = (payload: { tripId?: string; members?: TripMemberPresence[] }) => {
      if (unmounted || payload.tripId !== tripId || !Array.isArray(payload.members)) return;
      setMembers(hydrateFromSnapshot(payload.members));
      setSnapshotLoaded(true);
      setSocketError(null);
    };

    const onLocationUpdated = (payload: LocationUpdatedEvent) => {
      if (unmounted || payload.tripId !== tripId) return;
      setMembers((prev) => applyLocationUpdate(prev, payload));
    };

    const onMemberOnline = (payload: MemberOnlineEvent) => {
      if (unmounted || payload.tripId !== tripId) return;
      setMembers((prev) => applyMemberOnline(prev, payload));
    };

    const onMemberOffline = (payload: MemberOfflineEvent) => {
      if (unmounted || payload.tripId !== tripId) return;
      setMembers((prev) => applyMemberOffline(prev, payload));
    };

    const onMemberLeft = (payload: MemberLeftEvent) => {
      if (unmounted || payload.tripId !== tripId) return;
      if (currentUserRef.current && payload.userId === currentUserRef.current.id) {
        setRemovedFromTrip(true);
      }
      setMembers((prev) => applyMemberLeft(prev, payload));
    };

    const onTripEnded = (payload: { tripId?: string }) => {
      if (unmounted || payload.tripId !== tripId) return;
      setTripEnded(true);
    };

    const onVoiceRoomStatus = (payload: VoiceRoomStatus & { tripId?: string }) => {
      if (unmounted || payload.tripId !== tripId) return;
      setVoiceRoomStatus({
        currentCount: Number(payload.currentCount) || 0,
        limit: Number(payload.limit) || 6,
        participantUserIds: Array.isArray(payload.participantUserIds)
          ? payload.participantUserIds
          : [],
      });
    };

    const onChatMessage = (payload: TripChatMessage) => {
      if (unmounted || payload.tripId !== tripId) return;
      setChatMessages((prev) => appendChatMessage(prev, payload));
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.io.on('reconnect_attempt', onReconnectAttempt);
    socket.on('connect_error', onConnectError);
    socket.on('trip:snapshot', onTripSnapshot);
    socket.on('location:updated', onLocationUpdated);
    socket.on('member:online', onMemberOnline);
    socket.on('member:offline', onMemberOffline);
    socket.on('member:left', onMemberLeft);
    socket.on('trip:ended', onTripEnded);
    socket.on('voice:room_status', onVoiceRoomStatus);
    socket.on('chat:message', onChatMessage);

    return () => {
      unmounted = true;
      // Notify server this is a normal departure so it never logs a false dead-zone dropout.
      if (socket.connected) {
        socket.emit('trip:graceful_disconnect', { tripId });
        socket.emit('trip:leave_room', { tripId });
      }
      socket.io.off('reconnect_attempt', onReconnectAttempt);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.off('trip:snapshot', onTripSnapshot);
      socket.off('location:updated', onLocationUpdated);
      socket.off('member:online', onMemberOnline);
      socket.off('member:offline', onMemberOffline);
      socket.off('member:left', onMemberLeft);
      socket.off('trip:ended', onTripEnded);
      socket.off('voice:room_status', onVoiceRoomStatus);
      socket.off('chat:message', onChatMessage);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [tripId, enabled]);

  const disconnectGracefully = useCallback(() => {
    const socket = socketRef.current;
    if (!socket) return;
    if (socket.connected) {
      socket.emit('trip:graceful_disconnect', { tripId });
      socket.emit('trip:leave_room', { tripId });
    }
    socket.disconnect();
  }, [tripId]);

  const emitLocation = useCallback(
    async (lat: number, lng: number): Promise<EmitLocationResult> => {
      const socket = socketRef.current;
      if (!socket || !socket.connected) {
        return { ok: false, errorMessage: 'Wait for live connection before sharing location.' };
      }

      const timestamp = new Date().toISOString();

      return await new Promise<EmitLocationResult>((resolve) => {
        socket.emit(
          'location:update',
          { tripId, lat, lng, timestamp },
          (ack?: LocationAckResponse) => {
            if (!ack || !ack.ok) {
              const rateLimited = ack?.error?.code === 'RATE_LIMITED';
              resolve({
                ok: false,
                rateLimited,
                errorMessage: ack?.error?.message ?? 'Could not send location update.',
              });
              return;
            }

            // Server broadcasts with socket.to(room) (excluding sender), so apply our own confirmed pin locally.
            const me = currentUserRef.current;
            if (me) {
              setMembers((prev) =>
                applyLocationUpdate(prev, {
                  tripId,
                  userId: me.id,
                  displayName: me.displayName,
                  lat,
                  lng,
                  timestamp: ack.timestamp ?? timestamp,
                  status: 'online',
                }),
              );
            }
            resolve({ ok: true });
          },
        );
      });
    },
    [tripId],
  );

  const sendChatMessage = useCallback(
    async (rawText: string): Promise<SendChatResult> => {
      const text = rawText.trim();
      if (!text) {
        return { ok: false, errorMessage: 'Enter a message first.' };
      }
      const socket = socketRef.current;
      if (!socket || !socket.connected) {
        return { ok: false, errorMessage: 'Wait for live connection before sending messages.' };
      }

      const clientMessageId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

      return await new Promise<SendChatResult>((resolve) => {
        socket.emit(
          'chat:send',
          { tripId, text, clientMessageId },
          (ack?: ChatSendAckResponse) => {
            if (!ack || !ack.ok) {
              resolve({
                ok: false,
                errorMessage: ack?.error?.message ?? 'Could not send message.',
              });
              return;
            }
            if (ack.message) {
              setChatMessages((prev) => appendChatMessage(prev, ack.message!));
            }
            resolve({ ok: true });
          },
        );
      });
    },
    [tripId],
  );

  return {
    socketRef,
    members,
    voiceRoomStatus,
    chatMessages,
    connectionState,
    socketError,
    snapshotLoaded,
    tripEnded,
    removedFromTrip,
    emitLocation,
    sendChatMessage,
    disconnectGracefully,
  };
}

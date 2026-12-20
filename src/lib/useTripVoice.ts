import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { ConvoyVoiceClient } from '../client/voiceClient.ts';
import type { VoicePeerView } from '../server/realtime/voiceRoomManager.ts';
import {
  DEFAULT_SPEAKING_HOLD_MS,
  DEFAULT_SPEAKING_RMS_THRESHOLD,
  DEFAULT_VOICE_LIMIT,
  SpeakingActivityTracker,
  classifyMicrophoneError,
  computeAudioRms,
  createInitialPttState,
  createInitialVoiceRoomStatus,
  isVoiceRoomFull,
  pressPushToTalk,
  releasePushToTalk,
  setPttJoined,
  type PushToTalkState,
  type VoicePanelMode,
  type VoicePeerItem,
  type VoiceRoomStatus,
} from './tripVoice.ts';

interface StreamAudioMonitor {
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  samples: Float32Array<ArrayBuffer>;
  tracker: SpeakingActivityTracker;
}

interface UseTripVoiceOptions {
  socketRef: React.RefObject<Socket | null>;
  tripId: string;
  currentUserId: string | null;
  voiceRoomStatus: VoiceRoomStatus;
  disabled?: boolean;
}

const AUDIO_POLL_INTERVAL_MS = 85;

export function useTripVoice({
  socketRef,
  tripId,
  currentUserId,
  voiceRoomStatus,
  disabled = false,
}: UseTripVoiceOptions) {
  const [phase, setPhase] = useState<VoicePanelMode>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [ptt, setPtt] = useState<PushToTalkState>(() => createInitialPttState());
  const [localSpeaking, setLocalSpeaking] = useState(false);
  const [localLevel, setLocalLevel] = useState(0);
  const [peers, setPeers] = useState<VoicePeerItem[]>([]);
  const [turnConfigured, setTurnConfigured] = useState<boolean | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Array<{ userId: string; stream: MediaStream }>>(
    [],
  );

  const clientRef = useRef<ConvoyVoiceClient | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const localMonitorRef = useRef<StreamAudioMonitor | null>(null);
  const remoteMonitorsRef = useRef<Map<string, StreamAudioMonitor>>(new Map());
  const pollTimerRef = useRef<number | null>(null);
  const pttRef = useRef<PushToTalkState>(ptt);
  pttRef.current = ptt;
  const phaseRef = useRef<VoicePanelMode>(phase);
  phaseRef.current = phase;
  const unmountedRef = useRef(false);
  const voiceRoomStatusRef = useRef<VoiceRoomStatus>(voiceRoomStatus);
  voiceRoomStatusRef.current = voiceRoomStatus;

  const stopMonitor = (monitor: StreamAudioMonitor | null | undefined) => {
    if (!monitor) return;
    try {
      monitor.source.disconnect();
    } catch {
      // Node may already be disconnected.
    }
    try {
      monitor.analyser.disconnect();
    } catch {
      // Node may already be disconnected.
    }
    monitor.tracker.reset();
  };

  const stopAllAudioMonitors = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    stopMonitor(localMonitorRef.current);
    localMonitorRef.current = null;
    for (const monitor of remoteMonitorsRef.current.values()) {
      stopMonitor(monitor);
    }
    remoteMonitorsRef.current.clear();

    const ctx = audioCtxRef.current;
    audioCtxRef.current = null;
    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => {});
    }
    if (!unmountedRef.current) {
      setLocalSpeaking(false);
      setLocalLevel(0);
    }
  }, []);

  const ensureAudioContext = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new AudioCtx();
    }
    if (audioCtxRef.current.state === 'suspended') {
      void audioCtxRef.current.resume().catch(() => {});
    }
    return audioCtxRef.current;
  }, []);

  const createMonitor = useCallback(
    (stream: MediaStream): StreamAudioMonitor | null => {
      const ctx = ensureAudioContext();
      if (!ctx || stream.getAudioTracks().length === 0) return null;
      try {
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.2;
        source.connect(analyser);
        const samples = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
        return {
          source,
          analyser,
          samples,
          tracker: new SpeakingActivityTracker(
            DEFAULT_SPEAKING_RMS_THRESHOLD,
            DEFAULT_SPEAKING_HOLD_MS,
          ),
        };
      } catch {
        return null;
      }
    },
    [ensureAudioContext],
  );

  const startAudioPolling = useCallback(() => {
    if (pollTimerRef.current !== null) return;
    pollTimerRef.current = window.setInterval(() => {
      if (unmountedRef.current) return;
      const now = performance.now();

      const localMon = localMonitorRef.current;
      if (localMon) {
        const transmitting = pttRef.current.transmitting;
        let rms = 0;
        if (transmitting) {
          localMon.analyser.getFloatTimeDomainData(localMon.samples);
          rms = computeAudioRms(localMon.samples);
        }
        const speaking = localMon.tracker.update(rms, now, transmitting);
        setLocalSpeaking((prev) => (prev === speaking ? prev : speaking));
        const normalized = Math.min(1, rms * 6);
        setLocalLevel((prev) => (Math.abs(prev - normalized) < 0.04 ? prev : normalized));
      } else {
        setLocalSpeaking((prev) => (prev ? false : prev));
        setLocalLevel((prev) => (prev === 0 ? prev : 0));
      }

      const remoteEntries = Array.from(remoteMonitorsRef.current.entries());
      if (remoteEntries.length > 0) {
        const speakingByPeer = new Map<string, boolean>();
        for (const [userId, mon] of remoteEntries) {
          mon.analyser.getFloatTimeDomainData(mon.samples);
          const rms = computeAudioRms(mon.samples);
          speakingByPeer.set(userId, mon.tracker.update(rms, now, true));
        }

        setPeers((prev) => {
          let changed = false;
          const next = prev.map((peer) => {
            const speaking = speakingByPeer.get(peer.userId);
            if (speaking === undefined || speaking === peer.isSpeaking) {
              return peer;
            }
            changed = true;
            return { ...peer, isSpeaking: speaking };
          });
          return changed ? next : prev;
        });
      }
    }, AUDIO_POLL_INTERVAL_MS);
  }, []);

  const leaveVoice = useCallback(async () => {
    const client = clientRef.current;
    clientRef.current = null;
    stopAllAudioMonitors();

    if (!unmountedRef.current) {
      setPtt(createInitialPttState());
      setPeers([]);
      setRemoteStreams([]);
      setLocalSpeaking(false);
      setLocalLevel(0);
      setTurnConfigured(null);
      setErrorMessage(null);
      setPhase('idle');
    }

    if (client) {
      await client.leaveVoice();
    }
  }, [stopAllAudioMonitors]);

  const joinVoice = useCallback(async () => {
    if (disabled) return;
    if (phaseRef.current === 'connected' || phaseRef.current === 'requesting_mic' || phaseRef.current === 'joining') {
      return;
    }

    const latestStatus = voiceRoomStatusRef.current;
    if (isVoiceRoomFull(latestStatus, currentUserId, false)) {
      const limit = latestStatus.limit || DEFAULT_VOICE_LIMIT;
      setPhase('full');
      setErrorMessage(
        `Voice full (${Math.max(latestStatus.currentCount, limit)}/${limit}). Use trip chat below while a slot opens up.`,
      );
      return;
    }

    const socket = socketRef.current;
    if (!socket || !socket.connected) {
      setPhase('error');
      setErrorMessage('Wait for the live connection before joining voice.');
      return;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setPhase('error');
      setErrorMessage(
        'Voice chat requires a browser with microphone support over HTTPS or localhost. You can still use trip chat below.',
      );
      return;
    }

    setErrorMessage(null);
    setPhase('requesting_mic');
    // Initialize/resume AudioContext inside the user's click gesture so autoplay never blocks audio.
    ensureAudioContext();

    const client = new ConvoyVoiceClient({
      socket,
      tripId,
      acquireMicrophone: async () => {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
        if (!unmountedRef.current) {
          setPhase('joining');
        }
        return stream;
      },
      callbacks: {
        onLocalStream: (stream) => {
          stopMonitor(localMonitorRef.current);
          localMonitorRef.current = stream ? createMonitor(stream) : null;
          if (stream) {
            startAudioPolling();
          }
        },
        onPeerJoined: (peer: VoicePeerView) => {
          if (unmountedRef.current) return;
          setPeers((prev) => {
            if (prev.some((p) => p.userId === peer.userId)) {
              return prev;
            }
            return [
              ...prev,
              {
                userId: peer.userId,
                displayName: peer.displayName,
                joinedAt: peer.joinedAt,
                pttActive: peer.talking,
                isSpeaking: false,
                connectionState: 'connecting',
              },
            ];
          });
        },
        onPeerLeft: (userId: string) => {
          stopMonitor(remoteMonitorsRef.current.get(userId));
          remoteMonitorsRef.current.delete(userId);
          if (unmountedRef.current) return;
          setPeers((prev) => prev.filter((p) => p.userId !== userId));
          setRemoteStreams((prev) => prev.filter((entry) => entry.userId !== userId));
        },
        onPeerStream: (userId: string, stream: MediaStream) => {
          if (unmountedRef.current) return;
          stopMonitor(remoteMonitorsRef.current.get(userId));
          const monitor = createMonitor(stream);
          if (monitor) {
            remoteMonitorsRef.current.set(userId, monitor);
            startAudioPolling();
          }
          setRemoteStreams((prev) => {
            const filtered = prev.filter((entry) => entry.userId !== userId);
            return [...filtered, { userId, stream }];
          });
        },
        onPeerTalkingChange: (userId: string, talking: boolean) => {
          if (unmountedRef.current) return;
          setPeers((prev) =>
            prev.map((p) =>
              p.userId === userId
                ? { ...p, pttActive: talking, isSpeaking: talking ? p.isSpeaking : false }
                : p,
            ),
          );
        },
        onPeerConnectionStateChange: (userId: string, state: RTCPeerConnectionState) => {
          if (unmountedRef.current) return;
          setPeers((prev) =>
            prev.map((p) => (p.userId === userId ? { ...p, connectionState: state } : p)),
          );
        },
        onError: (code: string, message: string) => {
          if (unmountedRef.current) return;
          if (code === 'VOICE_FULL') {
            setPhase('full');
            setErrorMessage(
              `${message} Use trip chat below while a slot opens up.`,
            );
            return;
          }
          if (code !== 'SIGNAL_ERROR') {
            setErrorMessage(message);
          }
        },
      },
    });

    clientRef.current = client;

    try {
      const joined = await client.joinVoice();
      if (unmountedRef.current) {
        await client.leaveVoice();
        return;
      }
      setTurnConfigured(joined.turnConfigured);
      setPtt((prev) => setPttJoined(prev, true));
      setPhase('connected');
      setErrorMessage(null);
    } catch (error) {
      stopAllAudioMonitors();
      clientRef.current = null;
      if (unmountedRef.current) return;

      const msg = error instanceof Error ? error.message : '';
      if (msg.startsWith('VOICE_FULL')) {
        const limit = latestStatus.limit || DEFAULT_VOICE_LIMIT;
        setPhase('full');
        setErrorMessage(
          `Voice full (${Math.max(latestStatus.currentCount, limit)}/${limit}). Use trip chat below while a slot opens up.`,
        );
        return;
      }

      if (msg.startsWith('FORBIDDEN')) {
        setPhase('error');
        setErrorMessage(msg.replace(/^FORBIDDEN:\s*/, ''));
        return;
      }

      setPhase('error');
      setErrorMessage(classifyMicrophoneError(error));
    }
  }, [
    disabled,
    currentUserId,
    socketRef,
    tripId,
    ensureAudioContext,
    createMonitor,
    startAudioPolling,
    stopAllAudioMonitors,
  ]);

  const startTalking = useCallback(() => {
    const client = clientRef.current;
    if (!client || !client.isJoined()) return;
    ensureAudioContext();
    setPtt((prev) => pressPushToTalk(prev));
    client.startTalking();
  }, [ensureAudioContext]);

  const stopTalking = useCallback(() => {
    const client = clientRef.current;
    setPtt((prev) => releasePushToTalk(prev));
    setLocalSpeaking(false);
    setLocalLevel(0);
    if (localMonitorRef.current) {
      localMonitorRef.current.tracker.reset();
    }
    if (client) {
      client.stopTalking();
    }
  }, []);

  // Automatically clear the "full" state if a slot opens up while user is waiting.
  useEffect(() => {
    if (phase === 'full' && !isVoiceRoomFull(voiceRoomStatus, currentUserId, false)) {
      setPhase('idle');
      setErrorMessage(null);
    }
  }, [phase, voiceRoomStatus, currentUserId]);

  // Tear down voice automatically if the trip ends or user leaves/is removed.
  useEffect(() => {
    if (disabled && clientRef.current) {
      void leaveVoice();
    }
  }, [disabled, leaveVoice]);

  // Also release push-to-talk if window loses focus or tab goes hidden so mic never stays stuck open.
  useEffect(() => {
    const handleVisibilityOrBlur = () => {
      if (pttRef.current.transmitting) {
        stopTalking();
      }
    };
    window.addEventListener('blur', handleVisibilityOrBlur);
    document.addEventListener('visibilitychange', handleVisibilityOrBlur);
    return () => {
      window.removeEventListener('blur', handleVisibilityOrBlur);
      document.removeEventListener('visibilitychange', handleVisibilityOrBlur);
    };
  }, [stopTalking]);

  // Clean up media streams, peer connections, and AudioContext on unmount/navigation.
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      const client = clientRef.current;
      clientRef.current = null;
      stopAllAudioMonitors();
      if (client) {
        void client.leaveVoice();
      }
    };
  }, [tripId, stopAllAudioMonitors]);

  const speakingUserIds = new Set<string>();
  if (localSpeaking && currentUserId) {
    speakingUserIds.add(currentUserId);
  }
  for (const peer of peers) {
    if (peer.isSpeaking) {
      speakingUserIds.add(peer.userId);
    }
  }

  return {
    phase,
    errorMessage,
    ptt,
    localSpeaking,
    localLevel,
    peers,
    remoteStreams,
    turnConfigured,
    speakingUserIds,
    joinVoice,
    leaveVoice,
    startTalking,
    stopTalking,
    effectiveRoomStatus: voiceRoomStatus ?? createInitialVoiceRoomStatus(),
  };
}

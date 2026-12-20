export const DEFAULT_VOICE_LIMIT = 6;
export const DEFAULT_SPEAKING_RMS_THRESHOLD = 0.035;
export const DEFAULT_SPEAKING_HOLD_MS = 240;
export const MAX_CHAT_HISTORY = 200;

export interface VoiceRoomStatus {
  currentCount: number;
  limit: number;
  participantUserIds: string[];
}

export interface VoicePeerItem {
  userId: string;
  displayName: string;
  joinedAt: string;
  /** True when the peer is holding push-to-talk (keying their mic). */
  pttActive: boolean;
  /** True when actual Web Audio volume activity is detected on their stream. */
  isSpeaking: boolean;
  connectionState: string;
}

export type VoicePanelMode = 'idle' | 'requesting_mic' | 'joining' | 'connected' | 'full' | 'error';

export interface PushToTalkState {
  joined: boolean;
  /** True when local microphone track is unmuted and transmitting. */
  transmitting: boolean;
  /** True when microphone track is muted (default safe state). */
  muted: boolean;
}

export interface TripChatMessage {
  id: string;
  tripId: string;
  userId: string;
  displayName: string;
  text: string;
  createdAt: string;
}

export function createInitialVoiceRoomStatus(limit = DEFAULT_VOICE_LIMIT): VoiceRoomStatus {
  return {
    currentCount: 0,
    limit,
    participantUserIds: [],
  };
}

export function createInitialPttState(): PushToTalkState {
  return {
    joined: false,
    transmitting: false,
    muted: true,
  };
}

export function setPttJoined(state: PushToTalkState, joined: boolean): PushToTalkState {
  if (!joined) {
    return createInitialPttState();
  }
  return {
    joined: true,
    transmitting: false,
    muted: true,
  };
}

/**
 * Transitions push-to-talk state to unmuted/transmitting when pressed & held.
 * No-op if the user has not joined voice yet.
 */
export function pressPushToTalk(state: PushToTalkState): PushToTalkState {
  if (!state.joined || state.transmitting) {
    return state;
  }
  return {
    joined: true,
    transmitting: true,
    muted: false,
  };
}

/**
 * Transitions push-to-talk state back to muted immediately on release.
 */
export function releasePushToTalk(state: PushToTalkState): PushToTalkState {
  if (!state.transmitting && state.muted) {
    return state;
  }
  return {
    joined: state.joined,
    transmitting: false,
    muted: true,
  };
}

/**
 * Returns true when voice is at its mesh participant cap and the current user
 * does not already occupy one of those slots.
 */
export function isVoiceRoomFull(
  status: VoiceRoomStatus,
  currentUserId: string | null,
  alreadyJoined = false,
): boolean {
  if (alreadyJoined) {
    return false;
  }
  if (currentUserId && status.participantUserIds.includes(currentUserId)) {
    return false;
  }
  return status.limit > 0 && status.currentCount >= status.limit;
}

export function formatVoiceCapacity(currentCount: number, limit: number): string {
  const safeLimit = limit > 0 ? limit : DEFAULT_VOICE_LIMIT;
  if (currentCount >= safeLimit) {
    return `Voice full (${currentCount}/${safeLimit})`;
  }
  return `${currentCount}/${safeLimit} in voice`;
}

export interface VoiceViewStateInput {
  phase: VoicePanelMode;
  roomStatus: VoiceRoomStatus;
  currentUserId: string | null;
  errorMessage: string | null;
}

export interface VoiceViewState {
  mode: VoicePanelMode;
  capacityLabel: string;
  isFull: boolean;
  canJoin: boolean;
  showChatFallbackNotice: boolean;
  bannerMessage: string | null;
}

export function deriveVoiceViewState(input: VoiceViewStateInput): VoiceViewState {
  const alreadyJoined = input.phase === 'connected';
  const isFull =
    input.phase === 'full' ||
    (!alreadyJoined && isVoiceRoomFull(input.roomStatus, input.currentUserId, alreadyJoined));
  const capacityLabel = isFull
    ? `Voice full (${Math.max(input.roomStatus.currentCount, input.roomStatus.limit)}/${input.roomStatus.limit || DEFAULT_VOICE_LIMIT})`
    : formatVoiceCapacity(input.roomStatus.currentCount, input.roomStatus.limit);

  if (isFull) {
    return {
      mode: 'full',
      capacityLabel,
      isFull: true,
      canJoin: false,
      showChatFallbackNotice: true,
      bannerMessage:
        input.errorMessage ??
        `Voice full (${Math.max(input.roomStatus.currentCount, input.roomStatus.limit)}/${input.roomStatus.limit || DEFAULT_VOICE_LIMIT}). Use trip chat below while a slot opens up.`,
    };
  }

  return {
    mode: input.phase,
    capacityLabel,
    isFull: false,
    canJoin: input.phase === 'idle' || input.phase === 'error',
    showChatFallbackNotice: input.phase === 'error',
    bannerMessage: input.errorMessage,
  };
}

/**
 * Computes Root-Mean-Square (RMS) amplitude from normalized PCM audio samples (-1..1).
 */
export function computeAudioRms(samples: ArrayLike<number>): number {
  const len = samples.length;
  if (len === 0) {
    return 0;
  }
  let sumSquares = 0;
  for (let i = 0; i < len; i += 1) {
    const sample = samples[i] ?? 0;
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / len);
}

/**
 * Stateful RMS threshold detector with release hold hysteresis so the
 * "currently talking" indicator tracks real audio energy without flickering
 * between spoken syllables.
 */
export class SpeakingActivityTracker {
  private lastLoudAtMs = -Infinity;
  private active = false;

  constructor(
    private readonly threshold = DEFAULT_SPEAKING_RMS_THRESHOLD,
    private readonly holdMs = DEFAULT_SPEAKING_HOLD_MS,
  ) {}

  update(rms: number, nowMs: number, enabled = true): boolean {
    if (!enabled) {
      this.active = false;
      this.lastLoudAtMs = -Infinity;
      return false;
    }

    if (rms >= this.threshold) {
      this.lastLoudAtMs = nowMs;
      this.active = true;
      return true;
    }

    if (this.active && nowMs - this.lastLoudAtMs <= this.holdMs) {
      return true;
    }

    this.active = false;
    return false;
  }

  isSpeaking(): boolean {
    return this.active;
  }

  reset(): void {
    this.active = false;
    this.lastLoudAtMs = -Infinity;
  }
}

export function classifyMicrophoneError(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone permission denied. Allow mic access in your browser settings to join voice, or use trip chat below.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone detected on this device. You can still follow the map and use trip chat below.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Microphone is busy in another app. Close it and try again, or use trip chat below.';
  }
  return 'Could not access your microphone. You can still use the live map and trip chat below.';
}

/**
 * Idempotently appends a chat message, deduplicating by `id` and capping
 * retained client history so long trips stay lightweight.
 */
export function appendChatMessage(
  messages: readonly TripChatMessage[],
  incoming: TripChatMessage,
  maxMessages = MAX_CHAT_HISTORY,
): TripChatMessage[] {
  if (messages.some((m) => m.id === incoming.id)) {
    return [...messages];
  }
  const next = [...messages, incoming];
  if (next.length > maxMessages) {
    return next.slice(next.length - maxMessages);
  }
  return next;
}

export function formatChatTimestamp(isoTimestamp: string): string {
  const ms = Date.parse(isoTimestamp);
  if (Number.isNaN(ms)) {
    return '';
  }
  return new Date(ms).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
}

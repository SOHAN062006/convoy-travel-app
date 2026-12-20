import { AlertCircle, Headphones, Mic, MicOff, PhoneOff, Volume2 } from 'lucide-react';
import { useEffect, useRef } from 'react';
import {
  deriveVoiceViewState,
  type PushToTalkState,
  type VoicePanelMode,
  type VoicePeerItem,
  type VoiceRoomStatus,
} from '../lib/tripVoice.ts';

function RemoteAudioElement({ stream }: { stream: MediaStream }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.srcObject = stream;
    void el.play().catch(() => {
      // Autoplay will resume on the next user interaction (e.g. pressing Push-to-Talk).
    });
    return () => {
      el.srcObject = null;
    };
  }, [stream]);

  return <audio ref={audioRef} autoPlay playsInline className="hidden" />;
}

export interface VoicePanelProps {
  phase: VoicePanelMode;
  roomStatus: VoiceRoomStatus;
  currentUserId: string | null;
  errorMessage: string | null;
  ptt: PushToTalkState;
  localSpeaking: boolean;
  localLevel: number;
  peers: VoicePeerItem[];
  remoteStreams: Array<{ userId: string; stream: MediaStream }>;
  connectionReady: boolean;
  disabled?: boolean;
  onJoinVoice: () => void;
  onLeaveVoice: () => void;
  onStartTalking: () => void;
  onStopTalking: () => void;
}

export function VoicePanel({
  phase,
  roomStatus,
  currentUserId,
  errorMessage,
  ptt,
  localSpeaking,
  localLevel,
  peers,
  remoteStreams,
  connectionReady,
  disabled = false,
  onJoinVoice,
  onLeaveVoice,
  onStartTalking,
  onStopTalking,
}: VoicePanelProps) {
  const view = deriveVoiceViewState({
    phase,
    roomStatus,
    currentUserId,
    errorMessage,
  });

  const isConnected = phase === 'connected';
  const isBusy = phase === 'requesting_mic' || phase === 'joining';
  const activeSpeakers = [
    ...(localSpeaking ? ['You'] : []),
    ...peers.filter((p) => p.isSpeaking).map((p) => p.displayName),
  ];

  const handleTouchStart = (event: React.TouchEvent<HTMLButtonElement>) => {
    event.preventDefault();
    onStartTalking();
  };

  const handleTouchEnd = (event: React.TouchEvent<HTMLButtonElement>) => {
    event.preventDefault();
    onStopTalking();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
      event.preventDefault();
      onStartTalking();
    }
  };

  const handleKeyUp = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      onStopTalking();
    }
  };

  return (
    <section
      aria-label="Walkie-talkie voice"
      data-testid="voice-panel"
      data-voice-mode={view.mode}
      className="rounded-[24px] border border-[#2A3038] bg-[#1B1F26] p-6"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="inline-flex items-center gap-2 font-display text-lg font-semibold text-[#F2F4F7]">
          <Headphones className="h-4 w-4 text-[#5B8DEF]" strokeWidth={1.75} />
          <span>Voice</span>
        </h2>
        <span
          data-testid="voice-capacity"
          className={`text-xs font-medium tabular-nums ${
            view.isFull
              ? 'text-[#FF9B73]'
              : isConnected
                ? 'text-[#5B8DEF]'
                : 'text-[#98A2B3]'
          }`}
        >
          {view.capacityLabel}
        </span>
      </div>

      {/* Hidden audio playback elements for active remote WebRTC peers */}
      {remoteStreams.map((entry) => (
        <RemoteAudioElement key={entry.userId} stream={entry.stream} />
      ))}

      {view.bannerMessage && (
        <div
          role={view.isFull ? 'status' : 'alert'}
          data-testid="voice-banner"
          className="mt-4 flex items-start gap-2.5 rounded-2xl border border-[#FF7A45]/40 bg-[#12151A] px-3.5 py-3 text-xs leading-relaxed text-[#FFB597]"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FF7A45]" strokeWidth={1.75} />
          <span>{view.bannerMessage}</span>
        </div>
      )}

      {!isConnected && (
        <div className="mt-4">
          <button
            type="button"
            disabled={disabled || isBusy || view.isFull || !connectionReady}
            onClick={onJoinVoice}
            className={`inline-flex h-11 w-full items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold whitespace-nowrap transition-colors ${
              view.isFull
                ? 'border border-[#FF7A45]/40 bg-[#12151A] text-[#FF9B73] cursor-not-allowed'
                : 'bg-[#5B8DEF] text-[#12151A] hover:bg-[#77A0F2] disabled:cursor-not-allowed disabled:opacity-55 cursor-pointer'
            }`}
          >
            {view.isFull ? (
              <>
                <MicOff className="h-4 w-4 shrink-0" strokeWidth={2} />
                <span>{view.capacityLabel}</span>
              </>
            ) : (
              <>
                <Mic className="h-4 w-4 shrink-0" strokeWidth={2} />
                <span>
                  {phase === 'requesting_mic'
                    ? 'Allow microphone…'
                    : phase === 'joining'
                      ? 'Joining voice…'
                      : 'Join voice'}
                </span>
              </>
            )}
          </button>

          <p className="mt-2.5 text-xs leading-relaxed text-[#6E7787]">
            {view.isFull
              ? 'All 6 voice channels are in use. Trip chat stays open for everyone.'
              : 'Mic permission is only requested after you tap Join voice. Starts muted until you hold to talk.'}
          </p>
        </div>
      )}

      {isConnected && (
        <div className="mt-4 space-y-3.5">
          {/* Active speaker readout driven by real Web Audio volume detection */}
          <div className="flex min-h-[24px] items-center justify-between gap-2 text-xs">
            {activeSpeakers.length > 0 ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-[#FF9B73]">
                <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#FF7A45]" strokeWidth={2} />
                <span className="truncate">
                  {activeSpeakers.join(', ')} {activeSpeakers.length === 1 ? 'talking' : 'talking'}
                </span>
              </span>
            ) : (
              <span className="text-[#98A2B3]">
                {peers.length === 0
                  ? 'Listening · waiting for others in voice'
                  : `Listening · ${peers.length} connected`}
              </span>
            )}
            <span className="shrink-0 text-[11px] font-medium text-[#6E7787]">
              {ptt.transmitting ? 'Mic live' : 'Muted'}
            </span>
          </div>

          {/* Push-to-talk button: mouse + touch + keyboard accessible */}
          <button
            type="button"
            data-testid="ptt-button"
            aria-pressed={ptt.transmitting}
            aria-label={ptt.transmitting ? 'Transmitting. Release to mute' : 'Hold to talk'}
            onMouseDown={onStartTalking}
            onMouseUp={onStopTalking}
            onMouseLeave={() => {
              if (ptt.transmitting) onStopTalking();
            }}
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
            onTouchCancel={handleTouchEnd}
            onKeyDown={handleKeyDown}
            onKeyUp={handleKeyUp}
            onContextMenu={(e) => e.preventDefault()}
            className={`relative flex h-14 w-full touch-none select-none items-center justify-center gap-2.5 overflow-hidden rounded-full px-5 text-sm font-semibold transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF7A45] ${
              ptt.transmitting
                ? 'bg-[#FF7A45] text-[#12151A] scale-[0.99]'
                : 'border border-[#FF7A45]/50 bg-[#12151A] text-[#F2F4F7] hover:border-[#FF7A45]'
            }`}
          >
            {ptt.transmitting ? (
              <Mic className="relative z-10 h-4 w-4 shrink-0" strokeWidth={2.25} />
            ) : (
              <MicOff className="relative z-10 h-4 w-4 shrink-0 text-[#98A2B3]" strokeWidth={2} />
            )}
            <span className="relative z-10 whitespace-nowrap">
              {ptt.transmitting ? 'Release to mute' : 'Hold to talk'}
            </span>
          </button>

          {/* Subtle real-time input meter shown only while transmitting */}
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#12151A]">
            <div
              className="h-full origin-left rounded-full bg-[#FF7A45] transition-transform duration-75"
              style={{
                transform: `scaleX(${ptt.transmitting ? Math.max(0.04, localLevel) : 0})`,
              }}
            />
          </div>

          <button
            type="button"
            onClick={onLeaveVoice}
            className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-full border border-[#2A3038] bg-[#12151A] px-4 text-xs font-medium text-[#98A2B3] whitespace-nowrap transition-colors hover:border-[#FF7A45]/60 hover:text-[#FF9B73] cursor-pointer"
          >
            <PhoneOff className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
            <span>Leave voice</span>
          </button>
        </div>
      )}
    </section>
  );
}

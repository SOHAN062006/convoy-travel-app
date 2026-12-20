import {
  AlertCircle,
  ArrowLeft,
  Check,
  Copy,
  LocateFixed,
  LogOut,
  MapPinOff,
  Radio,
  Users,
  Volume2,
  WifiOff,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TripChatPanel } from '../components/TripChatPanel.tsx';
import { TripLiveMap } from '../components/TripLiveMap.tsx';
import { VoicePanel } from '../components/VoicePanel.tsx';
import { ApiError, convoyApi, type TripDetail } from '../lib/apiClient.ts';
import { useAuth } from '../lib/authContext.tsx';
import {
  buildMapMarkers,
  formatLastSeen,
  type TripMemberPresence,
} from '../lib/tripPresence.ts';
import { useTripSocket } from '../lib/useTripSocket.ts';
import { useTripVoice } from '../lib/useTripVoice.ts';

interface ActiveTripPageProps {
  tripId: string;
  navigate: (to: string, options?: { replace?: boolean }) => void;
}

const GPS_MIN_INTERVAL_MS = 3000;

export function ActiveTripPage({ tripId, navigate }: ActiveTripPageProps) {
  const { user } = useAuth();
  const [trip, setTrip] = useState<TripDetail | null>(null);
  const [loadingTrip, setLoadingTrip] = useState(true);
  const [tripError, setTripError] = useState<string | null>(null);

  const [copied, setCopied] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const [sharingGps, setSharingGps] = useState(false);
  const [locationFeedback, setLocationFeedback] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ lat: number; lng: number; seq: number } | null>(
    null,
  );
  const [nowMs, setNowMs] = useState(() => Date.now());

  const watchIdRef = useRef<number | null>(null);
  const lastSentAtRef = useRef<number>(0);

  const loadTrip = useCallback(async () => {
    setLoadingTrip(true);
    setTripError(null);
    try {
      const detail = await convoyApi.getTripDetail(tripId);
      setTrip(detail);
    } catch (err) {
      if (err instanceof ApiError) {
        setTripError(err.message);
      } else {
        setTripError('Could not load trip details.');
      }
    } finally {
      setLoadingTrip(false);
    }
  }, [tripId]);

  useEffect(() => {
    void loadTrip();
  }, [loadTrip]);

  // Lightweight tick solely to keep "last seen [time ago]" labels accurate on screen.
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const currentUserRef = useMemo(
    () => (user ? { id: user.id, displayName: user.displayName || user.email } : null),
    [user],
  );

  const socketEnabled = Boolean(trip && trip.status === 'active' && !loadingTrip && !tripError);

  const {
    socketRef,
    members: liveMembers,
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
  } = useTripSocket({
    tripId,
    enabled: socketEnabled,
    currentUser: currentUserRef,
  });

  const isEnded = trip?.status === 'ended' || tripEnded;
  const tripInactive = isEnded || removedFromTrip;

  const voice = useTripVoice({
    socketRef,
    tripId,
    currentUserId: user?.id ?? null,
    voiceRoomStatus,
    disabled: tripInactive,
  });

  // Fallback to REST member roster while the initial socket snapshot is still arriving.
  const displayedMembers: TripMemberPresence[] = useMemo(() => {
    if (snapshotLoaded || liveMembers.length > 0) {
      return liveMembers;
    }
    if (!trip) {
      return [];
    }
    return trip.members.map((m) => ({
      userId: m.userId,
      displayName: m.displayName,
      role: m.role,
      status: 'offline',
      location: null,
      lastSeenAt: null,
    }));
  }, [snapshotLoaded, liveMembers, trip]);

  const markers = useMemo(
    () => buildMapMarkers(displayedMembers, user?.id ?? null, nowMs),
    [displayedMembers, user?.id, nowMs],
  );

  const otherMembersCount = useMemo(
    () => displayedMembers.filter((m) => m.userId !== user?.id).length,
    [displayedMembers, user?.id],
  );

  const onlineCount = useMemo(
    () => displayedMembers.filter((m) => m.status === 'online').length,
    [displayedMembers],
  );

  const stopGpsWatch = useCallback(() => {
    if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setSharingGps(false);
  }, []);

  useEffect(() => {
    return () => stopGpsWatch();
  }, [stopGpsWatch]);

  useEffect(() => {
    if (isEnded || removedFromTrip) {
      stopGpsWatch();
    }
  }, [isEnded, removedFromTrip, stopGpsWatch]);

  useEffect(() => {
    if (connectionState === 'connected') {
      setLocationFeedback((prev) =>
        prev === 'Wait for live connection before sharing location.' ? null : prev,
      );
    }
  }, [connectionState]);

  const sendPosition = useCallback(
    async (lat: number, lng: number, force = false) => {
      const now = Date.now();
      if (!force && now - lastSentAtRef.current < GPS_MIN_INTERVAL_MS) {
        return;
      }
      lastSentAtRef.current = now;
      const result = await emitLocation(lat, lng);
      if (!result.ok) {
        setLocationFeedback(result.errorMessage ?? 'Could not share location.');
      } else {
        setLocationFeedback(null);
      }
    },
    [emitLocation],
  );

  const handleToggleGps = () => {
    if (sharingGps) {
      stopGpsWatch();
      setLocationFeedback(null);
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocationFeedback(
        'Geolocation is unavailable in this browser. Click anywhere on the map to update your pin.',
      );
      return;
    }

    setLocationFeedback(null);
    setSharingGps(true);

    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        void sendPosition(position.coords.latitude, position.coords.longitude, false);
      },
      (geoErr) => {
        stopGpsWatch();
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setLocationFeedback(
            'Location permission denied. Allow location access or click the map to place your pin.',
          );
        } else {
          setLocationFeedback(
            'Could not acquire GPS fix. Click anywhere on the map to place your pin.',
          );
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 5000,
        timeout: 15_000,
      },
    );
  };

  const handleMapPick = useCallback(
    (lat: number, lng: number) => {
      if (isEnded || removedFromTrip) return;
      void sendPosition(lat, lng, true);
    },
    [isEnded, removedFromTrip, sendPosition],
  );

  const handleCopyCode = async () => {
    if (!trip) return;
    try {
      await navigator.clipboard.writeText(trip.joinCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be restricted in embedded preview contexts.
    }
  };

  const handleLeaveTrip = async () => {
    setLeaving(true);
    setTripError(null);
    try {
      await convoyApi.leaveTrip(tripId);
      stopGpsWatch();
      await voice.leaveVoice();
      disconnectGracefully();
      navigate('/dashboard', { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setTripError(err.message);
      } else {
        setTripError('Failed to leave trip.');
      }
      setLeaving(false);
      setConfirmLeave(false);
    }
  };

  const focusMember = (member: TripMemberPresence) => {
    if (!member.location) return;
    setFocusRequest({
      lat: member.location.lat,
      lng: member.location.lng,
      seq: Date.now(),
    });
  };

  const connectionBadge = (() => {
    if (isEnded) {
      return {
        label: 'Trip ended',
        classes: 'border-[#2A3038] bg-[#12151A] text-[#98A2B3]',
      };
    }
    if (connectionState === 'connected') {
      return {
        label: 'Live',
        classes: 'border-[#5B8DEF]/40 bg-[#5B8DEF]/10 text-[#5B8DEF]',
      };
    }
    if (connectionState === 'reconnecting' || connectionState === 'connecting') {
      return {
        label: connectionState === 'reconnecting' ? 'Reconnecting…' : 'Connecting…',
        classes: 'border-[#FF7A45]/40 bg-[#FF7A45]/10 text-[#FF9B73]',
      };
    }
    return {
      label: 'Disconnected',
      classes: 'border-[#FF7A45]/40 bg-[#FF7A45]/10 text-[#FF9B73]',
    };
  })();

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => navigate('/dashboard')}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#98A2B3] transition-colors hover:text-[#F2F4F7] cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" strokeWidth={1.75} />
          <span>Back to trips</span>
        </button>

        {trip && (
          <div className="flex flex-wrap items-center gap-2.5">
            <span
              className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium ${connectionBadge.classes}`}
            >
              {connectionState === 'connected' && !isEnded ? (
                <Radio className="h-3.5 w-3.5" strokeWidth={2} />
              ) : (
                <WifiOff className="h-3.5 w-3.5" strokeWidth={1.75} />
              )}
              <span>{connectionBadge.label}</span>
            </span>

            <button
              type="button"
              onClick={() => void handleCopyCode()}
              aria-label={`Copy join code ${trip.joinCode}`}
              className="inline-flex h-8 items-center gap-2 rounded-full border border-[#2A3038] bg-[#1B1F26] px-3.5 text-xs font-medium text-[#F2F4F7] transition-colors hover:border-[#5B8DEF]/60 cursor-pointer"
            >
              <span className="text-[#98A2B3]">Code</span>
              <span className="font-mono tracking-wider text-[#FF7A45]">{trip.joinCode}</span>
              {copied ? (
                <Check className="h-3.5 w-3.5 text-[#5B8DEF]" strokeWidth={2} />
              ) : (
                <Copy className="h-3.5 w-3.5 text-[#98A2B3]" strokeWidth={1.75} />
              )}
            </button>
          </div>
        )}
      </div>

      {loadingTrip && (
        <div className="mt-6 grid gap-5 lg:grid-cols-[1fr_360px]">
          <div className="h-[460px] animate-pulse rounded-[24px] border border-[#2A3038] bg-[#1B1F26] lg:h-[640px]" />
          <div className="h-[360px] animate-pulse rounded-[24px] border border-[#2A3038] bg-[#1B1F26]" />
        </div>
      )}

      {!loadingTrip && tripError && (
        <div
          role="alert"
          className="mt-6 flex items-start gap-3 rounded-[20px] border border-[#FF7A45]/40 bg-[#1B1F26] p-6"
        >
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#FF7A45]" strokeWidth={1.75} />
          <div>
            <p className="font-medium text-[#F2F4F7]">Trip unavailable</p>
            <p className="mt-1 text-sm text-[#98A2B3]">{tripError}</p>
          </div>
        </div>
      )}

      {!loadingTrip && trip && (
        <div className="mt-5 grid items-stretch gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
          {/* Live Leaflet + OpenStreetMap view */}
          <div className="flex flex-col gap-5">
            {(isEnded || removedFromTrip) && (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-2xl border border-[#FF7A45]/40 bg-[#1B1F26] px-4 py-3 text-sm text-[#FFB597]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FF7A45]" strokeWidth={2} />
                <span>
                  {removedFromTrip
                    ? 'You are no longer a member of this trip.'
                    : 'This trip has ended. Live location sharing is paused.'}
                </span>
              </div>
            )}

            {socketError && !isEnded && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-2xl border border-[#FF7A45]/40 bg-[#1B1F26] px-4 py-3 text-sm text-[#FFB597]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FF7A45]" strokeWidth={2} />
                <span>{socketError}</span>
              </div>
            )}

            <div className="h-[420px] w-full lg:h-[520px]">
              <TripLiveMap
                markers={markers}
                onPickLocation={!tripInactive ? handleMapPick : undefined}
                focusRequest={focusRequest}
              />
            </div>

            <TripChatPanel
              messages={chatMessages}
              currentUserId={user?.id ?? null}
              connected={connectionState === 'connected'}
              disabled={tripInactive}
              onSendMessage={sendChatMessage}
            />
          </div>

          {/* Right / bottom trip controls & real-time member roster */}
          <aside className="flex flex-col gap-5">
            <section className="rounded-[24px] border border-[#2A3038] bg-[#1B1F26] p-6">
              <h1 className="font-display text-2xl font-bold tracking-tight text-[#F2F4F7]">
                {trip.name}
              </h1>
              {trip.description && (
                <p className="mt-1.5 text-sm leading-relaxed text-[#98A2B3]">
                  {trip.description}
                </p>
              )}

              {/* Shareable join code card */}
              <div className="mt-5 flex items-center justify-between gap-3 rounded-2xl border border-[#2A3038] bg-[#12151A] px-4 py-3">
                <div className="min-w-0">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-[#6E7787]">
                    Join code
                  </p>
                  <p className="mt-0.5 font-mono text-lg font-semibold tracking-[0.14em] text-[#FF7A45] tabular-nums">
                    {trip.joinCode}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyCode()}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-[#2A3038] bg-[#1B1F26] px-3.5 text-xs font-medium text-[#F2F4F7] transition-colors hover:border-[#5B8DEF]/60 cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[#5B8DEF]" strokeWidth={2} />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 text-[#98A2B3]" strokeWidth={1.75} />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>

              {/* Location sharing controls */}
              {!isEnded && !removedFromTrip && (
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={handleToggleGps}
                    className={`inline-flex h-11 w-full items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold transition-colors cursor-pointer ${
                      sharingGps
                        ? 'border border-[#5B8DEF]/50 bg-[#5B8DEF]/15 text-[#F2F4F7] hover:bg-[#5B8DEF]/25'
                        : 'bg-[#FF7A45] text-[#12151A] hover:bg-[#FF8F61]'
                    }`}
                  >
                    {sharingGps ? (
                      <>
                        <MapPinOff className="h-4 w-4 text-[#5B8DEF]" strokeWidth={2} />
                        <span>Stop sharing GPS</span>
                      </>
                    ) : (
                      <>
                        <LocateFixed className="h-4 w-4" strokeWidth={2} />
                        <span>Share my location</span>
                      </>
                    )}
                  </button>
                  <p className="mt-2.5 text-xs leading-relaxed text-[#6E7787]">
                    {sharingGps
                      ? 'Sending live GPS updates to your trip room. You can also click the map to reposition manually.'
                      : 'Enable live GPS or click anywhere on the map to place and move your marker.'}
                  </p>
                  {locationFeedback && (
                    <p role="alert" className="mt-2 text-xs text-[#FF9B73]">
                      {locationFeedback}
                    </p>
                  )}
                </div>
              )}
            </section>

            <VoicePanel
              phase={voice.phase}
              roomStatus={voiceRoomStatus}
              currentUserId={user?.id ?? null}
              errorMessage={voice.errorMessage}
              ptt={voice.ptt}
              localSpeaking={voice.localSpeaking}
              localLevel={voice.localLevel}
              peers={voice.peers}
              remoteStreams={voice.remoteStreams}
              connectionReady={connectionState === 'connected'}
              disabled={tripInactive}
              onJoinVoice={() => void voice.joinVoice()}
              onLeaveVoice={() => void voice.leaveVoice()}
              onStartTalking={voice.startTalking}
              onStopTalking={voice.stopTalking}
            />

            <section className="flex flex-1 flex-col rounded-[24px] border border-[#2A3038] bg-[#1B1F26] p-6">
              <div className="flex items-center justify-between gap-2">
                <h2 className="inline-flex items-center gap-2 font-display text-lg font-semibold text-[#F2F4F7]">
                  <Users className="h-4 w-4 text-[#5B8DEF]" strokeWidth={1.75} />
                  <span>Vehicles ({displayedMembers.length})</span>
                </h2>
                <span className="text-xs text-[#98A2B3] tabular-nums">
                  {onlineCount} online
                </span>
              </div>

              <ul className="mt-4 divide-y divide-[#2A3038]">
                {displayedMembers.map((member) => {
                  const isYou = Boolean(user && member.userId === user.id);
                  const isOnline = member.status === 'online';
                  const hasPin = member.location !== null;
                  const seenIso = member.lastSeenAt ?? member.location?.timestamp ?? null;
                  const inVoice =
                    (isYou && voice.phase === 'connected') ||
                    voiceRoomStatus.participantUserIds.includes(member.userId);
                  const isSpeaking = voice.speakingUserIds.has(member.userId);

                  return (
                    <li key={member.userId} className="py-3">
                      <button
                        type="button"
                        disabled={!hasPin}
                        onClick={() => focusMember(member)}
                        data-member-user-id={member.userId}
                        data-member-speaking={isSpeaking ? 'true' : 'false'}
                        data-member-in-voice={inVoice ? 'true' : 'false'}
                        className={`flex w-full items-center justify-between gap-3 rounded-xl px-2 py-1.5 text-left transition-colors ${
                          hasPin ? 'hover:bg-[#222730] cursor-pointer' : 'cursor-default'
                        } ${isSpeaking ? 'bg-[#FF7A45]/10' : ''} ${
                          isOnline ? 'opacity-100' : 'opacity-65'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <span
                            aria-hidden="true"
                            className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                              isSpeaking
                                ? 'bg-[#FF7A45] ring-2 ring-[#FF7A45]/40'
                                : isYou
                                  ? 'bg-[#FF7A45]'
                                  : isOnline
                                    ? 'bg-[#5B8DEF]'
                                    : 'border border-dashed border-[#98A2B3] bg-transparent'
                            }`}
                          />
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-[#F2F4F7]">
                              {member.displayName}
                              {isYou && (
                                <span className="ml-1.5 text-xs font-normal text-[#FF9B73]">
                                  (You)
                                </span>
                              )}
                            </p>
                            <p
                              className={`truncate text-xs ${
                                isSpeaking
                                  ? 'font-medium text-[#FF9B73]'
                                  : inVoice
                                    ? 'text-[#5B8DEF]'
                                    : 'text-[#98A2B3]'
                              }`}
                            >
                              {isSpeaking
                                ? 'Talking now'
                                : isOnline
                                  ? inVoice
                                    ? hasPin
                                      ? 'In voice · Live on map'
                                      : 'In voice · waiting for pin'
                                    : hasPin
                                      ? 'Live on map'
                                      : 'Connected · waiting for pin'
                                  : seenIso
                                    ? `last seen ${formatLastSeen(seenIso, nowMs)}`
                                    : 'Offline · no pin yet'}
                            </p>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {isSpeaking && (
                            <span
                              aria-label={`${member.displayName} is talking`}
                              className="inline-flex items-center gap-1 rounded-full bg-[#FF7A45]/20 px-2 py-0.5 text-[11px] font-medium text-[#FF9B73]"
                            >
                              <Volume2 className="h-3 w-3" strokeWidth={2} />
                              <span>Talking</span>
                            </span>
                          )}
                          <span className="shrink-0 rounded-full border border-[#2A3038] bg-[#12151A] px-2.5 py-0.5 text-[11px] font-medium capitalize text-[#98A2B3]">
                            {member.role}
                          </span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>

              {otherMembersCount === 0 && (
                <div className="mt-4 rounded-2xl border border-dashed border-[#2A3038] bg-[#12151A] px-4 py-3.5 text-xs leading-relaxed text-[#98A2B3]">
                  You are the only vehicle here right now. Share code{' '}
                  <span className="font-mono font-semibold text-[#FF7A45]">{trip.joinCode}</span>{' '}
                  so others can join and appear live on the map.
                </div>
              )}

              <div className="mt-auto pt-6">
                <div className="border-t border-[#2A3038] pt-5">
                  {!confirmLeave ? (
                    <button
                      type="button"
                      onClick={() => setConfirmLeave(true)}
                      className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-full border border-[#2A3038] bg-[#12151A] px-5 text-sm font-medium text-[#98A2B3] transition-colors hover:border-[#FF7A45]/60 hover:text-[#FF9B73] cursor-pointer"
                    >
                      <LogOut className="h-4 w-4" strokeWidth={1.75} />
                      <span>Leave trip</span>
                    </button>
                  ) : (
                    <div className="space-y-2.5">
                      <p className="text-center text-xs text-[#98A2B3]">
                        Leave this trip? If you are the owner, ownership transfers automatically.
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={leaving}
                          onClick={() => void handleLeaveTrip()}
                          className="inline-flex h-10 flex-1 items-center justify-center rounded-full bg-[#FF7A45] px-4 text-sm font-semibold text-[#12151A] hover:bg-[#FF8F61] disabled:opacity-60 cursor-pointer"
                        >
                          {leaving ? 'Leaving…' : 'Confirm leave'}
                        </button>
                        <button
                          type="button"
                          disabled={leaving}
                          onClick={() => setConfirmLeave(false)}
                          className="inline-flex h-10 flex-1 items-center justify-center rounded-full border border-[#2A3038] bg-[#12151A] px-4 text-sm font-medium text-[#F2F4F7] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </section>
          </aside>
        </div>
      )}
    </main>
  );
}

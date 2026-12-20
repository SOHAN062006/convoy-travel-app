import { AlertCircle, ArrowRight, Check, Copy, Plus, Route, Ticket } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, convoyApi, type TripSummary } from '../lib/apiClient.ts';
import { useAuth } from '../lib/authContext.tsx';

interface DashboardPageProps {
  navigate: (to: string) => void;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function DashboardPage({ navigate }: DashboardPageProps) {
  const { user } = useAuth();
  const [trips, setTrips] = useState<TripSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'active' | 'ended'>('active');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadTrips = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await convoyApi.listTrips();
      setTrips(list);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Could not load your trips. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTrips();
  }, [loadTrips]);

  const activeTrips = useMemo(() => trips.filter((t) => t.status === 'active'), [trips]);
  const pastTrips = useMemo(() => trips.filter((t) => t.status === 'ended'), [trips]);
  const visibleTrips = tab === 'active' ? activeTrips : pastTrips;

  const handleCopyCode = async (tripId: string, joinCode: string) => {
    try {
      await navigator.clipboard.writeText(joinCode);
      setCopiedId(tripId);
      setTimeout(() => setCopiedId((prev) => (prev === tripId ? null : prev)), 2000);
    } catch {
      // Clipboard may be restricted in some preview contexts.
    }
  };

  return (
    <main className="mx-auto max-w-5xl px-5 py-10 sm:px-8 sm:py-14">
      <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm font-medium text-[#5B8DEF]">
            {user?.displayName ? `Signed in as ${user.displayName}` : user?.email}
          </p>
          <h1 className="mt-1.5 font-display text-3xl font-bold tracking-tight text-[#F2F4F7] sm:text-4xl">
            Your trips
          </h1>
          <p className="mt-2 max-w-xl text-sm text-[#98A2B3] sm:text-base">
            Create a trip for your vehicles or join an existing one with a code. The live map view
            arrives in Stage 2.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => navigate('/trips/join')}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-full border border-[#2A3038] bg-[#1B1F26] px-5 text-sm font-medium text-[#F2F4F7] transition-colors hover:border-[#5B8DEF]/60 hover:bg-[#222730] whitespace-nowrap cursor-pointer"
          >
            <Ticket className="h-4 w-4 text-[#5B8DEF]" strokeWidth={1.75} />
            <span>Join with code</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/trips/new')}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#FF7A45] px-5 text-sm font-semibold text-[#12151A] transition-colors hover:bg-[#FF8F61] whitespace-nowrap cursor-pointer"
          >
            <Plus className="h-4 w-4" strokeWidth={2.25} />
            <span>Create trip</span>
          </button>
        </div>
      </div>

      {/* Segmented filter tabs */}
      <div
        role="tablist"
        aria-label="Trip status filter"
        className="mt-10 inline-flex items-center gap-1 rounded-full border border-[#2A3038] bg-[#1B1F26] p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'active'}
          onClick={() => setTab('active')}
          className={`h-9 rounded-full px-5 text-sm font-medium transition-colors whitespace-nowrap tabular-nums cursor-pointer ${
            tab === 'active'
              ? 'bg-[#12151A] text-[#F2F4F7]'
              : 'text-[#98A2B3] hover:text-[#F2F4F7]'
          }`}
        >
          Active ({activeTrips.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'ended'}
          onClick={() => setTab('ended')}
          className={`h-9 rounded-full px-5 text-sm font-medium transition-colors whitespace-nowrap tabular-nums cursor-pointer ${
            tab === 'ended'
              ? 'bg-[#12151A] text-[#F2F4F7]'
              : 'text-[#98A2B3] hover:text-[#F2F4F7]'
          }`}
        >
          Past ({pastTrips.length})
        </button>
      </div>

      <div className="mt-6">
        {loading && (
          <div className="grid gap-4 sm:grid-cols-2">
            {[0, 1].map((n) => (
              <div
                key={n}
                className="h-44 animate-pulse rounded-[20px] border border-[#2A3038] bg-[#1B1F26] p-6"
              />
            ))}
          </div>
        )}

        {!loading && error && (
          <div
            role="alert"
            className="flex flex-col items-start justify-between gap-4 rounded-[20px] border border-[#FF7A45]/40 bg-[#1B1F26] p-6 sm:flex-row sm:items-center"
          >
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#FF7A45]" strokeWidth={1.75} />
              <div>
                <p className="font-medium text-[#F2F4F7]">Couldn't load trips</p>
                <p className="mt-0.5 text-sm text-[#98A2B3]">{error}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadTrips()}
              className="inline-flex h-10 items-center justify-center rounded-full border border-[#2A3038] bg-[#12151A] px-5 text-sm font-medium text-[#F2F4F7] hover:border-[#FF7A45]/60 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {!loading && !error && visibleTrips.length === 0 && (
          <div className="rounded-[24px] border border-[#2A3038] bg-[#1B1F26] px-6 py-14 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-[#2A3038] bg-[#12151A] text-[#5B8DEF]">
              <Route className="h-5 w-5" strokeWidth={1.75} />
            </div>
            <h2 className="mt-4 font-display text-xl font-semibold text-[#F2F4F7]">
              {tab === 'active' ? 'No active trips yet' : 'No past trips'}
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-[#98A2B3]">
              {tab === 'active'
                ? 'Start a new trip to get a shareable code, or enter a code from another vehicle in your group.'
                : 'Trips you leave after everyone finishes will appear here.'}
            </p>
            {tab === 'active' && (
              <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => navigate('/trips/new')}
                  className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#FF7A45] px-6 text-sm font-semibold text-[#12151A] hover:bg-[#FF8F61] cursor-pointer"
                >
                  <span>Create a trip</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/trips/join')}
                  className="inline-flex h-11 items-center justify-center rounded-full border border-[#2A3038] bg-[#12151A] px-6 text-sm font-medium text-[#F2F4F7] hover:border-[#5B8DEF]/60 cursor-pointer"
                >
                  Join with code
                </button>
              </div>
            )}
          </div>
        )}

        {!loading && !error && visibleTrips.length > 0 && (
          <div className="grid gap-5 sm:grid-cols-2">
            {visibleTrips.map((trip) => {
              const isCopied = copiedId === trip.id;
              return (
                <article
                  key={trip.id}
                  className="flex flex-col justify-between rounded-[20px] border border-[#2A3038] bg-[#1B1F26] p-6 transition-colors hover:border-[#3A424D]"
                >
                  <div>
                    <div className="flex items-start justify-between gap-4">
                      <h2 className="font-display text-xl font-semibold text-[#F2F4F7] leading-snug">
                        {trip.name}
                      </h2>
                      <span
                        className={`shrink-0 rounded-full border px-3 py-0.5 text-xs font-medium capitalize ${
                          trip.role === 'owner'
                            ? 'border-[#FF7A45]/40 bg-[#FF7A45]/10 text-[#FF9B73]'
                            : 'border-[#2A3038] bg-[#12151A] text-[#98A2B3]'
                        }`}
                      >
                        {trip.role}
                      </span>
                    </div>

                    {trip.description && (
                      <p className="mt-2 line-clamp-2 text-sm text-[#98A2B3] leading-relaxed">
                        {trip.description}
                      </p>
                    )}

                    <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-[#98A2B3] tabular-nums">
                      <span>{trip.status === 'active' ? 'Active' : 'Ended'}</span>
                      <span aria-hidden="true">·</span>
                      <span>Joined {formatDate(trip.joinedAt)}</span>
                    </div>
                  </div>

                  <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[#2A3038] pt-4">
                    <button
                      type="button"
                      onClick={() => void handleCopyCode(trip.id, trip.joinCode)}
                      className="inline-flex h-9 items-center gap-2 rounded-full border border-[#2A3038] bg-[#12151A] px-3.5 text-xs font-medium text-[#F2F4F7] hover:border-[#5B8DEF]/60 cursor-pointer"
                      aria-label={`Copy join code ${trip.joinCode}`}
                    >
                      <span className="font-mono tracking-wider">{trip.joinCode}</span>
                      {isCopied ? (
                        <Check className="h-3.5 w-3.5 text-[#5B8DEF]" strokeWidth={2} />
                      ) : (
                        <Copy className="h-3.5 w-3.5 text-[#98A2B3]" strokeWidth={1.75} />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => navigate(`/trips/${trip.id}`)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-medium text-[#5B8DEF] transition-colors hover:bg-[#5B8DEF]/10 cursor-pointer"
                    >
                      <span>View details</span>
                      <ArrowRight className="h-3.5 w-3.5" strokeWidth={2} />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}

import { ArrowRight, MapPin, Radio, WifiOff } from 'lucide-react';
import { DeadZoneDiagramSvg } from '../components/DeadZoneDiagramSvg.tsx';
import { RouteDiagramSvg } from '../components/RouteDiagramSvg.tsx';
import { useAuth } from '../lib/authContext.tsx';

interface LandingPageProps {
  navigate: (to: string) => void;
}

export function LandingPage({ navigate }: LandingPageProps) {
  const { user } = useAuth();
  const primaryTarget = user ? '/dashboard' : '/signup';
  const primaryLabel = user ? 'Open your trips' : 'Start a trip';

  return (
    <div className="bg-[#12151A] text-[#F2F4F7]">
      {/* Hero section */}
      <section className="mx-auto max-w-6xl px-5 pb-20 pt-14 sm:px-8 sm:pb-24 sm:pt-20 lg:pb-28">
        <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-14">
          <div className="lg:col-span-6">
            <span className="inline-flex items-center rounded-full border border-[#2A3038] bg-[#1B1F26] px-4 py-1.5 text-xs font-medium text-[#98A2B3]">
              Built for multi-vehicle road travel
            </span>

            <h1 className="mt-6 font-display text-[clamp(2.35rem,4.4vw,3.85rem)] font-bold leading-[1.06] tracking-tight text-[#F2F4F7]">
              The best roads are the ones you share.
            </h1>

            <p className="mt-6 max-w-xl text-base leading-relaxed text-[#98A2B3] sm:text-lg">
              Keep every vehicle in your group connected across highways, mountain passes, and
              backroads—without juggling group texts, dropped calls, or guesswork.
            </p>

            <div className="mt-9 flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={() => navigate(primaryTarget)}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-[#FF7A45] px-7 text-sm font-semibold text-[#12151A] transition-colors hover:bg-[#FF8F61] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>{primaryLabel}</span>
                <ArrowRight className="h-4 w-4" strokeWidth={2} />
              </button>

              <button
                type="button"
                onClick={() => navigate(user ? '/trips/join' : '/login')}
                className="inline-flex h-12 items-center justify-center rounded-full border border-[#2A3038] bg-[#1B1F26] px-6 text-sm font-medium text-[#F2F4F7] transition-colors hover:border-[#5B8DEF]/60 hover:bg-[#222730] whitespace-nowrap shrink-0 cursor-pointer"
              >
                {user ? 'Join with a code' : 'Log in'}
              </button>
            </div>
          </div>

          <div className="lg:col-span-6">
            <RouteDiagramSvg />
          </div>
        </div>
      </section>

      {/* Problem statement section */}
      <section className="border-t border-[#2A3038] py-20 sm:py-24">
        <div className="mx-auto max-w-6xl px-5 sm:px-8">
          <div className="grid gap-10 lg:grid-cols-12 lg:items-start">
            <div className="lg:col-span-5">
              <h2 className="font-display text-3xl font-semibold leading-tight tracking-tight text-[#F2F4F7] sm:text-4xl">
                Traveling together breaks down the moment someone pulls ahead.
              </h2>
            </div>

            <div className="lg:col-span-7">
              <p className="text-base leading-relaxed text-[#98A2B3] sm:text-lg">
                Standard maps are built for a single vehicle. Once your group spreads across traffic
                lights, fuel stops, or winding terrain, staying coordinated turns into endless phone
                calls and distracted texting—right when reception disappears.
              </p>

              <div className="mt-8 grid gap-5 sm:grid-cols-2">
                <div className="rounded-[20px] border border-[#2A3038] bg-[#1B1F26] p-6">
                  <p className="font-display text-lg font-semibold text-[#F2F4F7]">
                    No more silent disappearances
                  </p>
                  <p className="mt-2 text-sm leading-relaxed text-[#98A2B3]">
                    When a vehicle loses coverage, everyone sees the last confirmed position and
                    time instead of watching a pin vanish without warning.
                  </p>
                </div>

                <div className="rounded-[20px] border border-[#2A3038] bg-[#1B1F26] p-6">
                  <p className="font-display text-lg font-semibold text-[#F2F4F7]">
                    Built for every kind of ride
                  </p>
                  <p className="mt-2 text-sm leading-relaxed text-[#98A2B3]">
                    Whether you ride motorcycles, haul campervans, drive trucks, or caravan in
                    mixed vehicles, everyone joins the same trip with one short code.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Feature highlights */}
      <section id="features" className="border-t border-[#2A3038] py-20 sm:py-24">
        <div className="mx-auto max-w-6xl px-5 sm:px-8">
          <div className="max-w-2xl">
            <span className="inline-flex items-center rounded-full border border-[#2A3038] bg-[#1B1F26] px-4 py-1 text-xs font-medium text-[#5B8DEF]">
              Core capabilities
            </span>
            <h2 className="mt-5 font-display text-3xl font-semibold leading-tight tracking-tight text-[#F2F4F7] sm:text-4xl">
              Three essentials for keeping every vehicle on the same page.
            </h2>
          </div>

          <div className="mt-12 grid gap-6 lg:grid-cols-12">
            {/* Highlight 1: Live location (wider lead card) */}
            <article className="rounded-[24px] border border-[#2A3038] bg-[#1B1F26] p-7 sm:p-8 lg:col-span-5 flex flex-col justify-between">
              <div>
                <div className="inline-flex h-12 w-12 items-center justify-center rounded-full border border-[#2A3038] bg-[#12151A] text-[#5B8DEF]">
                  <MapPin className="h-5 w-5" strokeWidth={1.75} />
                </div>
                <h3 className="mt-6 font-display text-2xl font-semibold text-[#F2F4F7]">
                  Live location sharing
                </h3>
                <p className="mt-3 text-sm leading-relaxed text-[#98A2B3] sm:text-base">
                  Every vehicle in your trip shares updates into one private trip room. Reconnecting
                  riders immediately see where everyone else is, and dropped signals keep a
                  persistent last-seen pin on the route.
                </p>
              </div>
              <p className="mt-8 text-xs font-medium text-[#5B8DEF]">
                Scoped strictly to members of your trip
              </p>
            </article>

            {/* Right stacked pair */}
            <div className="grid gap-6 lg:col-span-7 sm:grid-cols-2 lg:grid-cols-1">
              <article className="rounded-[24px] border border-[#2A3038] bg-[#1B1F26] p-7 sm:p-8">
                <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
                  <div className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-[#2A3038] bg-[#12151A] text-[#FF7A45]">
                    <Radio className="h-5 w-5" strokeWidth={1.75} />
                  </div>
                  <div>
                    <h3 className="font-display text-2xl font-semibold text-[#F2F4F7]">
                      Walkie-talk voice
                    </h3>
                    <p className="mt-3 text-sm leading-relaxed text-[#98A2B3] sm:text-base">
                      Push-to-talk audio stays muted by default and opens only while you hold the
                      button. Call out fuel stops, road hazards, or detours instantly across
                      vehicles without dialing a number.
                    </p>
                  </div>
                </div>
              </article>

              <article className="rounded-[24px] border border-[#2A3038] bg-[#1B1F26] p-7 sm:p-8">
                <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
                  <div className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-[#2A3038] bg-[#12151A] text-[#FF7A45]">
                    <WifiOff className="h-5 w-5" strokeWidth={1.75} />
                  </div>
                  <div>
                    <h3 className="font-display text-2xl font-semibold text-[#F2F4F7]">
                      Dead-zone warnings
                    </h3>
                    <p className="mt-3 text-sm leading-relaxed text-[#98A2B3] sm:text-base">
                      Know when a stretch of highway or mountain road ahead is likely to lose cell
                      service before your vehicles roll into it, so everyone can plan regroup points
                      while you still have signal.
                    </p>
                  </div>
                </div>
              </article>
            </div>
          </div>
        </div>
      </section>

      {/* How dead-zone warnings work */}
      <section id="dead-zones" className="border-t border-[#2A3038] py-20 sm:py-24">
        <div className="mx-auto max-w-6xl px-5 sm:px-8">
          <div className="max-w-2xl">
            <span className="inline-flex items-center rounded-full border border-[#2A3038] bg-[#1B1F26] px-4 py-1 text-xs font-medium text-[#FF7A45]">
              How it works
            </span>
            <h2 className="mt-5 font-display text-3xl font-semibold leading-tight tracking-tight text-[#F2F4F7] sm:text-4xl">
              Dead-zone warnings built on evidence, not guesswork.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-[#98A2B3]">
              Convoy keeps early estimates clearly separate from confirmed dropouts, and never
              treats one bumpy ride as proof that a road has lost coverage.
            </p>
          </div>

          <div className="mt-10">
            <DeadZoneDiagramSvg />
          </div>

          <div className="mt-8 grid gap-6 md:grid-cols-3">
            <div className="rounded-[20px] border border-[#2A3038] bg-[#1B1F26] p-6">
              <span className="text-xs font-medium text-[#5B8DEF]">Step 1</span>
              <h3 className="mt-2 font-display text-xl font-semibold text-[#F2F4F7]">
                Grid-based baseline
              </h3>
              <p className="mt-2.5 text-sm leading-relaxed text-[#98A2B3]">
                Routes are divided into consistent geographic segments and seeded with nearby cell
                tower density as an unconfirmed starting estimate.
              </p>
            </div>

            <div className="rounded-[20px] border border-[#2A3038] bg-[#1B1F26] p-6">
              <span className="text-xs font-medium text-[#5B8DEF]">Step 2</span>
              <h3 className="mt-2 font-display text-xl font-semibold text-[#F2F4F7]">
                Independent confirmation
              </h3>
              <p className="mt-2.5 text-sm leading-relaxed text-[#98A2B3]">
                Only abrupt disconnects—never closing the app or leaving a trip—are recorded. A
                segment is promoted only after separate trips report drops along the same stretch,
                and expires automatically when coverage improves.
              </p>
            </div>

            <div className="rounded-[20px] border border-[#2A3038] bg-[#1B1F26] p-6">
              <span className="text-xs font-medium text-[#FF7A45]">Step 3</span>
              <h3 className="mt-2 font-display text-xl font-semibold text-[#F2F4F7]">
                Heads-up along your heading
              </h3>
              <p className="mt-2.5 text-sm leading-relaxed text-[#98A2B3]">
                As vehicles move, Convoy projects ahead along their direction of travel and alerts
                your trip room before reaching a confirmed or estimated gap—with smart cooldowns so
                you are never spammed.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Closing call to action */}
      <section className="border-t border-[#2A3038] py-20 sm:py-24">
        <div className="mx-auto max-w-6xl px-5 sm:px-8">
          <div className="rounded-[24px] border border-[#2A3038] bg-[#1B1F26] px-7 py-14 text-center sm:px-14 sm:py-18">
            <h2 className="mx-auto max-w-2xl font-display text-3xl font-semibold leading-tight tracking-tight text-[#F2F4F7] sm:text-4xl">
              Ready for your next shared road trip?
            </h2>
            <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed text-[#98A2B3]">
              Create a trip in seconds, share the short join code with every vehicle in your group,
              and stay connected from the first mile to the last.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
              <button
                type="button"
                onClick={() => navigate(primaryTarget)}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-[#FF7A45] px-8 text-sm font-semibold text-[#12151A] transition-colors hover:bg-[#FF8F61] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>{user ? 'Go to trips' : 'Create free account'}</span>
                <ArrowRight className="h-4 w-4" strokeWidth={2} />
              </button>
              <button
                type="button"
                onClick={() => navigate(user ? '/trips/join' : '/login')}
                className="inline-flex h-12 items-center justify-center rounded-full border border-[#2A3038] bg-[#12151A] px-7 text-sm font-medium text-[#F2F4F7] transition-colors hover:border-[#5B8DEF]/60 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {user ? 'Join a trip' : 'I already have an account'}
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Quiet footer */}
      <footer className="border-t border-[#2A3038] py-10">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-4 px-5 text-sm text-[#98A2B3] sm:flex-row sm:items-center sm:px-8">
          <span className="font-display text-base font-semibold text-[#F2F4F7]">Convoy</span>
          <div className="flex flex-wrap items-center gap-6">
            <a
              href="#features"
              onClick={(e) => {
                e.preventDefault();
                navigate('#features');
              }}
              className="transition-colors hover:text-[#F2F4F7]"
            >
              Features
            </a>
            <a
              href="#dead-zones"
              onClick={(e) => {
                e.preventDefault();
                navigate('#dead-zones');
              }}
              className="transition-colors hover:text-[#F2F4F7]"
            >
              Dead zones
            </a>
            <a
              href={user ? '/dashboard' : '/login'}
              onClick={(e) => {
                e.preventDefault();
                navigate(user ? '/dashboard' : '/login');
              }}
              className="transition-colors hover:text-[#F2F4F7]"
            >
              {user ? 'Trips' : 'Log in'}
            </a>
            <span className="text-[#6E7787]">© {new Date().getFullYear()} Convoy</span>
          </div>
        </div>
      </footer>
    </div>
  );
}

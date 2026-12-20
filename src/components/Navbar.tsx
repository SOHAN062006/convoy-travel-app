import { Menu, X } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '../lib/authContext.tsx';

interface NavbarProps {
  pathname: string;
  navigate: (to: string, options?: { replace?: boolean }) => void;
}

export function Navbar({ pathname, navigate }: NavbarProps) {
  const { user, logout } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  const go = (to: string) => {
    setMobileOpen(false);
    navigate(to);
  };

  const handleLogout = async () => {
    setMobileOpen(false);
    await logout();
    navigate('/', { replace: true });
  };

  const isLanding = pathname === '/';

  return (
    <header className="sticky top-0 z-40 border-b border-[#2A3038] bg-[#12151A]/90 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-8 px-5 sm:px-8">
        {/* Zone 1: Single-line brand wordmark */}
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            go('/');
          }}
          className="font-display text-xl font-bold tracking-tight text-[#F2F4F7] whitespace-nowrap shrink-0"
        >
          Convoy
        </a>

        {/* Zone 2: Clean single-line navigation links */}
        <nav
          aria-label="Primary"
          className="hidden md:flex items-center gap-7 text-sm font-medium text-[#98A2B3]"
        >
          {user ? (
            <>
              <a
                href="/dashboard"
                onClick={(e) => {
                  e.preventDefault();
                  go('/dashboard');
                }}
                className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#F2F4F7] ${
                  pathname === '/dashboard' ? 'text-[#F2F4F7]' : ''
                }`}
              >
                Trips
              </a>
              <a
                href="/trips/new"
                onClick={(e) => {
                  e.preventDefault();
                  go('/trips/new');
                }}
                className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#F2F4F7] ${
                  pathname === '/trips/new' ? 'text-[#F2F4F7]' : ''
                }`}
              >
                Create trip
              </a>
              <a
                href="/trips/join"
                onClick={(e) => {
                  e.preventDefault();
                  go('/trips/join');
                }}
                className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#F2F4F7] ${
                  pathname === '/trips/join' ? 'text-[#F2F4F7]' : ''
                }`}
              >
                Join trip
              </a>
            </>
          ) : (
            <>
              <a
                href={isLanding ? '#features' : '/#features'}
                onClick={(e) => {
                  e.preventDefault();
                  go(isLanding ? '#features' : '/#features');
                }}
                className="whitespace-nowrap shrink-0 transition-colors hover:text-[#F2F4F7]"
              >
                Features
              </a>
              <a
                href={isLanding ? '#dead-zones' : '/#dead-zones'}
                onClick={(e) => {
                  e.preventDefault();
                  go(isLanding ? '#dead-zones' : '/#dead-zones');
                }}
                className="whitespace-nowrap shrink-0 transition-colors hover:text-[#F2F4F7]"
              >
                Dead zones
              </a>
              <a
                href="/login"
                onClick={(e) => {
                  e.preventDefault();
                  go('/login');
                }}
                className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#F2F4F7] ${
                  pathname === '/login' ? 'text-[#F2F4F7]' : ''
                }`}
              >
                Log in
              </a>
            </>
          )}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="flex items-center gap-3 shrink-0">
          {user ? (
            <button
              type="button"
              onClick={handleLogout}
              className="hidden md:inline-flex h-10 items-center justify-center rounded-full border border-[#2A3038] bg-[#1B1F26] px-5 text-sm font-medium text-[#F2F4F7] transition-colors hover:border-[#FF7A45]/60 hover:bg-[#222730] whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign out
            </button>
          ) : (
            <button
              type="button"
              onClick={() => go('/signup')}
              className="hidden md:inline-flex h-10 items-center justify-center rounded-full bg-[#FF7A45] px-5 text-sm font-semibold text-[#12151A] transition-colors hover:bg-[#FF8F61] whitespace-nowrap shrink-0 cursor-pointer"
            >
              Start a trip
            </button>
          )}

          <button
            type="button"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((prev) => !prev)}
            className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-[#2A3038] bg-[#1B1F26] text-[#F2F4F7] md:hidden cursor-pointer"
          >
            {mobileOpen ? <X className="h-5 w-5" strokeWidth={1.75} /> : <Menu className="h-5 w-5" strokeWidth={1.75} />}
          </button>
        </div>
      </div>

      {/* Mobile menu drawer */}
      {mobileOpen && (
        <div className="border-t border-[#2A3038] bg-[#12151A] px-5 pb-6 pt-4 md:hidden">
          <div className="flex flex-col gap-2">
            {user ? (
              <>
                <button
                  type="button"
                  onClick={() => go('/dashboard')}
                  className="flex h-11 items-center rounded-2xl px-4 text-left text-base font-medium text-[#F2F4F7] hover:bg-[#1B1F26] cursor-pointer"
                >
                  Trips
                </button>
                <button
                  type="button"
                  onClick={() => go('/trips/new')}
                  className="flex h-11 items-center rounded-2xl px-4 text-left text-base font-medium text-[#F2F4F7] hover:bg-[#1B1F26] cursor-pointer"
                >
                  Create trip
                </button>
                <button
                  type="button"
                  onClick={() => go('/trips/join')}
                  className="flex h-11 items-center rounded-2xl px-4 text-left text-base font-medium text-[#F2F4F7] hover:bg-[#1B1F26] cursor-pointer"
                >
                  Join trip
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="mt-2 flex h-11 items-center justify-center rounded-full border border-[#2A3038] bg-[#1B1F26] px-5 text-sm font-medium text-[#F2F4F7] cursor-pointer"
                >
                  Sign out
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => go(isLanding ? '#features' : '/#features')}
                  className="flex h-11 items-center rounded-2xl px-4 text-left text-base font-medium text-[#F2F4F7] hover:bg-[#1B1F26] cursor-pointer"
                >
                  Features
                </button>
                <button
                  type="button"
                  onClick={() => go(isLanding ? '#dead-zones' : '/#dead-zones')}
                  className="flex h-11 items-center rounded-2xl px-4 text-left text-base font-medium text-[#F2F4F7] hover:bg-[#1B1F26] cursor-pointer"
                >
                  Dead zones
                </button>
                <button
                  type="button"
                  onClick={() => go('/login')}
                  className="flex h-11 items-center rounded-2xl px-4 text-left text-base font-medium text-[#F2F4F7] hover:bg-[#1B1F26] cursor-pointer"
                >
                  Log in
                </button>
                <button
                  type="button"
                  onClick={() => go('/signup')}
                  className="mt-2 flex h-12 items-center justify-center rounded-full bg-[#FF7A45] px-6 text-sm font-semibold text-[#12151A] cursor-pointer"
                >
                  Start a trip
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
}

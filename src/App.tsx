/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect, type ReactNode } from 'react';
import { Navbar } from './components/Navbar.tsx';
import { AuthProvider, useAuth } from './lib/authContext.tsx';
import { matchTripDetailRoute, useRouter } from './lib/router.ts';
import { CreateTripPage } from './pages/CreateTripPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { JoinTripPage } from './pages/JoinTripPage.tsx';
import { LandingPage } from './pages/LandingPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { SignupPage } from './pages/SignupPage.tsx';
import { ActiveTripPage } from './pages/ActiveTripPage.tsx';

function RequireAuth({
  pathname,
  navigate,
  children,
}: {
  pathname: string;
  navigate: (to: string, options?: { replace?: boolean }) => void;
  children: ReactNode;
}) {
  const { user, loading } = useAuth();

  useEffect(() => {
    if (!loading && !user) {
      navigate(`/login?next=${encodeURIComponent(pathname)}`, { replace: true });
    }
  }, [loading, user, pathname, navigate]);

  if (loading) {
    return (
      <main className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-5xl items-center justify-center px-5">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-[#2A3038] border-t-[#FF7A45]" />
      </main>
    );
  }

  if (!user) {
    return null;
  }

  return <>{children}</>;
}

function AppRoutes() {
  const { pathname, search, navigate } = useRouter();
  const tripId = matchTripDetailRoute(pathname);

  let content: ReactNode;

  if (pathname === '/') {
    content = <LandingPage navigate={navigate} />;
  } else if (pathname === '/login') {
    content = <LoginPage search={search} navigate={navigate} />;
  } else if (pathname === '/signup') {
    content = <SignupPage search={search} navigate={navigate} />;
  } else if (pathname === '/dashboard') {
    content = (
      <RequireAuth pathname={pathname} navigate={navigate}>
        <DashboardPage navigate={navigate} />
      </RequireAuth>
    );
  } else if (pathname === '/trips/new') {
    content = (
      <RequireAuth pathname={pathname} navigate={navigate}>
        <CreateTripPage navigate={navigate} />
      </RequireAuth>
    );
  } else if (pathname === '/trips/join') {
    content = (
      <RequireAuth pathname={pathname} navigate={navigate}>
        <JoinTripPage navigate={navigate} />
      </RequireAuth>
    );
  } else if (tripId) {
    content = (
      <RequireAuth pathname={pathname} navigate={navigate}>
        <ActiveTripPage tripId={tripId} navigate={navigate} />
      </RequireAuth>
    );
  } else {
    content = <LandingPage navigate={navigate} />;
  }

  return (
    <div className="min-h-screen bg-[#12151A] text-[#F2F4F7]">
      <Navbar pathname={pathname} navigate={navigate} />
      {content}
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  );
}

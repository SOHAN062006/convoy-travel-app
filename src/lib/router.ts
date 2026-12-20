import { useCallback, useEffect, useState } from 'react';

export interface RouteState {
  pathname: string;
  search: string;
}

function readLocation(): RouteState {
  if (typeof window === 'undefined') {
    return { pathname: '/', search: '' };
  }
  return {
    pathname: window.location.pathname || '/',
    search: window.location.search || '',
  };
}

export function useRouter() {
  const [route, setRoute] = useState<RouteState>(readLocation);

  useEffect(() => {
    const onPopState = () => setRoute(readLocation());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((to: string, options: { replace?: boolean } = {}) => {
    if (typeof window === 'undefined') return;
    if (to.startsWith('#')) {
      const target = document.querySelector(to);
      target?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    const url = new URL(to, window.location.origin);
    if (options.replace) {
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    } else {
      window.history.pushState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
    setRoute({ pathname: url.pathname, search: url.search });
    if (url.hash) {
      requestAnimationFrame(() => {
        document.querySelector(url.hash)?.scrollIntoView({ behavior: 'smooth' });
      });
    } else {
      window.scrollTo({ top: 0 });
    }
  }, []);

  return { ...route, navigate };
}

export function matchTripDetailRoute(pathname: string): string | null {
  const match = pathname.match(/^\/trips\/([0-9a-fA-F-]{36})\/?$/);
  return match ? match[1] : null;
}

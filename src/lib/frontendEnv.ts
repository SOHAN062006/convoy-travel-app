/**
 * Frontend environment configuration.
 * - Defaults to same-origin relative URLs so cookies work cleanly in dev and production.
 * - Override via VITE_API_BASE_URL / VITE_SOCKET_URL when hosting the frontend separately
 *   (equivalents for standalone Next.js App Router: NEXT_PUBLIC_API_BASE_URL / NEXT_PUBLIC_SOCKET_URL).
 */
export function getApiBaseUrl(): string {
  const raw =
    (typeof import.meta !== 'undefined' &&
      (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL) ||
    '';
  return raw.replace(/\/+$/, '');
}

export function getSocketUrl(): string {
  const raw =
    (typeof import.meta !== 'undefined' &&
      (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_SOCKET_URL) ||
    '';
  return raw.replace(/\/+$/, '');
}

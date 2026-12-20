export const AUTH_COOKIE_NAME = 'convoy_token';

/**
 * Parses a raw HTTP `Cookie` header into a decoded key/value map without
 * pulling in extra middleware dependencies.
 */
export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) {
    return cookies;
  }

  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (!key) continue;
    const rawVal = part.slice(eqIdx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function extractAuthCookie(cookieHeader: string | undefined): string | null {
  const cookies = parseCookies(cookieHeader);
  const token = cookies[AUTH_COOKIE_NAME];
  return token && token.trim() ? token.trim() : null;
}

export interface CookieOptions {
  secure: boolean;
  maxAgeSeconds?: number;
}

export function serializeAuthCookie(token: string, options: CookieOptions): string {
  const maxAge = options.maxAgeSeconds ?? 7 * 24 * 60 * 60;
  const segments = [
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    options.secure ? 'SameSite=None' : 'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAge))}`,
  ];
  if (options.secure) {
    segments.push('Secure', 'Partitioned');
  }
  return segments.join('; ');
}

export function serializeClearAuthCookie(options: Pick<CookieOptions, 'secure'>): string {
  const segments = [
    `${AUTH_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    options.secure ? 'SameSite=None' : 'SameSite=Lax',
    'Max-Age=0',
  ];
  if (options.secure) {
    segments.push('Secure', 'Partitioned');
  }
  return segments.join('; ');
}

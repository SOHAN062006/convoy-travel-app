import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { io as ioClient, type Socket } from 'socket.io-client';
import {
  normalizeJoinCodeInput,
  resolvePostLoginRoute,
  validateCreateTripForm,
  validateJoinTripForm,
  validateLoginForm,
  validateSignupForm,
} from '../../lib/authValidation.ts';
import { AUTH_COOKIE_NAME } from '../cookies.ts';
import { startTestServer } from './testHelpers.ts';

function extractSetCookieValue(headers: Headers, cookieName: string): {
  raw: string | null;
  pair: string | null;
} {
  const getSetCookie = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const list: string[] =
    typeof getSetCookie === 'function'
      ? getSetCookie.call(headers)
      : (() => {
          const single = headers.get('set-cookie');
          return single ? [single] : [];
        })();

  const match = list.find((entry) => entry.startsWith(`${cookieName}=`)) ?? null;
  if (!match) {
    return { raw: null, pair: null };
  }
  const pair = match.split(';')[0]?.trim() ?? null;
  return { raw: match, pair };
}

describe('Frontend Stage 1 — Signup & Login Form Validation', () => {
  it('flags empty signup fields with clear inline messages', () => {
    const errors = validateSignupForm({
      displayName: '',
      email: '',
      password: '',
      confirmPassword: '',
    });
    assert.equal(errors.displayName, undefined);
    assert.ok(errors.email && errors.email.includes('email'));
    assert.ok(errors.password && errors.password.length > 0);
    assert.ok(errors.confirmPassword && errors.confirmPassword.length > 0);
  });

  it('rejects malformed email, short password, mismatched confirmation, and overly long name', () => {
    const errors = validateSignupForm({
      displayName: 'A'.repeat(81),
      email: 'not-an-email',
      password: 'short',
      confirmPassword: 'different-password',
    });
    assert.ok(errors.displayName);
    assert.ok(errors.email);
    assert.ok(errors.password && errors.password.includes('8'));
    assert.ok(errors.confirmPassword && errors.confirmPassword.toLowerCase().includes('match'));
  });

  it('passes valid signup values with optional blank display name', () => {
    const errors = validateSignupForm({
      displayName: '  ',
      email: 'driver@convoy.example',
      password: 'StrongPassword9!',
      confirmPassword: 'StrongPassword9!',
    });
    assert.deepEqual(errors, {});
  });

  it('validates login form email and password', () => {
    assert.deepEqual(
      validateLoginForm({ email: 'rider@convoy.example', password: 'Password123!' }),
      {},
    );
    const bad = validateLoginForm({ email: 'invalid@domain', password: '' });
    assert.ok(bad.email);
    assert.ok(bad.password);
  });

  it('validates create trip and join trip forms and normalizes join codes', () => {
    assert.equal(normalizeJoinCodeInput(' ab-34 cd '), 'AB34CD');
    assert.ok(validateCreateTripForm({ name: '   ', description: '' }).name);
    assert.deepEqual(validateCreateTripForm({ name: 'Coast Highway Run', description: 'Weekend trip' }), {});
    assert.ok(validateJoinTripForm({ joinCode: 'abc' }).joinCode);
    assert.ok(validateJoinTripForm({ joinCode: 'AB!@#$CD' }).joinCode);
    assert.deepEqual(validateJoinTripForm({ joinCode: 'AB34CD56' }), {});
  });
});

describe('Frontend Stage 1 — Login Redirect Safety', () => {
  it('defaults to /dashboard when next param is missing or unsafe', () => {
    assert.equal(resolvePostLoginRoute(null), '/dashboard');
    assert.equal(resolvePostLoginRoute(undefined), '/dashboard');
    assert.equal(resolvePostLoginRoute(''), '/dashboard');
    assert.equal(resolvePostLoginRoute('https://evil.example/steal'), '/dashboard');
    assert.equal(resolvePostLoginRoute('//evil.example/steal'), '/dashboard');
    assert.equal(resolvePostLoginRoute('/\\evil.example'), '/dashboard');
    assert.equal(resolvePostLoginRoute('/login'), '/dashboard');
    assert.equal(resolvePostLoginRoute('/signup?next=/dashboard'), '/dashboard');
  });

  it('preserves safe internal relative routes after login', () => {
    assert.equal(resolvePostLoginRoute('/dashboard'), '/dashboard');
    assert.equal(resolvePostLoginRoute('/trips/join'), '/trips/join');
    assert.equal(resolvePostLoginRoute('/trips/123e4567-e89b-12d3-a456-426614174000'), '/trips/123e4567-e89b-12d3-a456-426614174000');
  });
});

describe('Frontend Stage 1 — httpOnly Cookie Auth & Socket.IO Carryover', () => {
  it('sets httpOnly SameSite=Lax cookie on signup, authenticates /me and Socket.IO via cookie, and clears on logout', async () => {
    const srv = await startTestServer({ withRealtime: true });
    let socket: Socket | null = null;
    try {
      const signupRes = await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'cookie-driver@convoy.example',
          password: 'Password123!',
          displayName: 'Cookie Driver',
        }),
      });
      assert.equal(signupRes.status, 201);
      const { raw: setCookie, pair: cookiePair } = extractSetCookieValue(
        signupRes.headers,
        AUTH_COOKIE_NAME,
      );
      assert.ok(setCookie, 'Expected Set-Cookie header for convoy_token');
      assert.ok(/HttpOnly/i.test(setCookie), 'Auth cookie must be HttpOnly');
      assert.ok(/SameSite=Lax/i.test(setCookie), 'Auth cookie must set SameSite=Lax');
      assert.ok(cookiePair, 'Expected cookie name=value pair');

      // Authenticate GET /api/auth/me using ONLY the cookie (no Authorization header)
      const meRes = await fetch(`${srv.baseUrl}/api/auth/me`, {
        headers: { Cookie: cookiePair },
      });
      assert.equal(meRes.status, 200);
      const meBody = (await meRes.json()) as { user: { email: string; displayName: string } };
      assert.equal(meBody.user.email, 'cookie-driver@convoy.example');
      assert.equal(meBody.user.displayName, 'Cookie Driver');

      // Authenticate Socket.IO handshake using ONLY the cookie header (no auth.token)
      socket = ioClient(srv.baseUrl, {
        transports: ['websocket'],
        reconnection: false,
        extraHeaders: { Cookie: cookiePair },
      });
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Socket cookie auth timed out')), 4000);
        socket!.once('connect', () => {
          clearTimeout(timer);
          resolve();
        });
        socket!.once('connect_error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
      assert.equal(socket.connected, true);

      // Logout clears the cookie with Max-Age=0
      const logoutRes = await fetch(`${srv.baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Cookie: cookiePair },
      });
      assert.equal(logoutRes.status, 200);
      const { raw: clearedCookie } = extractSetCookieValue(logoutRes.headers, AUTH_COOKIE_NAME);
      assert.ok(clearedCookie, 'Expected clearing Set-Cookie header');
      assert.ok(/Max-Age=0/i.test(clearedCookie), 'Logout cookie must set Max-Age=0');
    } finally {
      if (socket) {
        socket.disconnect();
      }
      await srv.close();
    }
  });

  it('sets SameSite=None; Secure; Partitioned over HTTPS proxy and guards cookie mutations against cross-site Origin', async () => {
    const srv = await startTestServer();
    try {
      const signupRes = await fetch(`${srv.baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-Host': 'preview.example.run.app',
          Origin: 'https://preview.example.run.app',
        },
        body: JSON.stringify({
          email: 'iframe-driver@convoy.example',
          password: 'Password123!',
          displayName: 'Iframe Driver',
        }),
      });
      assert.equal(signupRes.status, 201);
      const { raw: setCookie, pair: cookiePair } = extractSetCookieValue(
        signupRes.headers,
        AUTH_COOKIE_NAME,
      );
      assert.ok(setCookie && cookiePair);
      assert.ok(/HttpOnly/i.test(setCookie), 'Expected HttpOnly');
      assert.ok(/SameSite=None/i.test(setCookie), 'Expected SameSite=None over HTTPS for iframe support');
      assert.ok(/;\s*Secure/i.test(setCookie), 'Expected Secure over HTTPS');
      assert.ok(/;\s*Partitioned/i.test(setCookie), 'Expected Partitioned (CHIPS) over HTTPS');

      // Matching Origin + X-Forwarded-Host is accepted for trip creation
      const createOk = await fetch(`${srv.baseUrl}/api/trips`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-Host': 'preview.example.run.app',
          Origin: 'https://preview.example.run.app',
        },
        body: JSON.stringify({ name: 'Iframe Test Run' }),
      });
      assert.equal(createOk.status, 201);

      // Untrusted cross-site Origin using cookie auth is blocked (403)
      const csrfBlocked = await fetch(`${srv.baseUrl}/api/trips`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-Host': 'preview.example.run.app',
          Origin: 'https://attacker.example',
        },
        body: JSON.stringify({ name: 'Forged Run' }),
      });
      assert.equal(csrfBlocked.status, 403);

      // Logout clears partitioned cookie with matching attributes
      const logoutRes = await fetch(`${srv.baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Cookie: cookiePair,
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-Host': 'preview.example.run.app',
          Origin: 'https://preview.example.run.app',
        },
      });
      assert.equal(logoutRes.status, 200);
      const { raw: clearedCookie } = extractSetCookieValue(logoutRes.headers, AUTH_COOKIE_NAME);
      assert.ok(clearedCookie);
      assert.ok(/Max-Age=0/i.test(clearedCookie));
      assert.ok(/SameSite=None/i.test(clearedCookie));
      assert.ok(/;\s*Secure/i.test(clearedCookie));
      assert.ok(/;\s*Partitioned/i.test(clearedCookie));
    } finally {
      await srv.close();
    }
  });
});

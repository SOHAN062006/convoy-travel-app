import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { startTestServer } from './testHelpers.ts';

test('POST /api/auth/signup creates user with bcrypt hash and returns JWT without exposing passwordHash', async () => {
  const srv = await startTestServer();
  try {
    const res = await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: '  Alice@Example.com ',
        password: 'SuperSecretPassword1',
        displayName: 'Alice',
      }),
    });

    assert.equal(res.status, 201);
    assert.ok(res.headers.get('x-request-id'));

    const body = (await res.json()) as {
      token: string;
      user: Record<string, unknown>;
    };
    assert.equal(typeof body.token, 'string');
    assert.ok(body.token.length > 20);
    assert.equal(body.user.email, 'alice@example.com');
    assert.equal(body.user.displayName, 'Alice');
    assert.equal('passwordHash' in body.user, false);
    assert.equal('password_hash' in body.user, false);

    const stored = await srv.userRepo.findByEmail('alice@example.com');
    assert.ok(stored?.passwordHash);
    assert.notEqual(stored.passwordHash, 'SuperSecretPassword1');
    assert.equal(await bcrypt.compare('SuperSecretPassword1', stored.passwordHash), true);
  } finally {
    await srv.close();
  }
});

test('POST /api/auth/signup fails with 409 on duplicate email', async () => {
  const srv = await startTestServer();
  try {
    const payload = JSON.stringify({ email: 'dup@example.com', password: 'Password123!' });
    const first = await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });
    assert.equal(first.status, 201);

    const second = await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });
    assert.equal(second.status, 409);
    const body = (await second.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'CONFLICT');
  } finally {
    await srv.close();
  }
});

test('POST /api/auth/signup fails with 400 on invalid email or short password', async () => {
  const srv = await startTestServer();
  try {
    const res = await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email', password: 'short' }),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as {
      error: { code: string; details: Array<{ field: string }> };
    };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details.length, 2);
  } finally {
    await srv.close();
  }
});

test('POST /api/auth/login succeeds with valid credentials and rejects wrong password', async () => {
  const srv = await startTestServer();
  try {
    await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', password: 'CorrectPassword1' }),
    });

    const okRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', password: 'CorrectPassword1' }),
    });
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as { token: string };

    const meRes = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${okBody.token}` },
    });
    assert.equal(meRes.status, 200);

    const badPassRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', password: 'WrongPassword!' }),
    });
    assert.equal(badPassRes.status, 401);

    const badTokenRes = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { Authorization: 'Bearer invalid.jwt.token' },
    });
    assert.equal(badTokenRes.status, 401);
  } finally {
    await srv.close();
  }
});

test('auth endpoints enforce rate limiting and survive malformed JSON', async () => {
  const srv = await startTestServer({
    config: { authRateLimitMax: 2, authRateLimitWindowMs: 60_000 },
  });
  try {
    const malformed = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad json',
    });
    assert.equal(malformed.status, 400);
    const malformedBody = (await malformed.json()) as { error: { code: string } };
    assert.equal(malformedBody.error.code, 'INVALID_JSON');

    await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nobody@example.com', password: 'Password123!' }),
    });

    const limited = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nobody@example.com', password: 'Password123!' }),
    });
    assert.equal(limited.status, 429);
    const limitedBody = (await limited.json()) as { error: { code: string } };
    assert.equal(limitedBody.error.code, 'RATE_LIMITED');

    // Health endpoint remains responsive after bad inputs and rate limits.
    const health = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(health.status, 200);
  } finally {
    await srv.close();
  }
});

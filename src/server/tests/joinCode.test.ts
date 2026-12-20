import test from 'node:test';
import assert from 'node:assert/strict';
import { JOIN_CODE_ALPHABET, generateJoinCode, normalizeJoinCode } from '../joinCode.ts';
import {
  createTripBodySchema,
  joinTripBodySchema,
  signupBodySchema,
  tripIdParamSchema,
} from '../validators.ts';

test('generateJoinCode creates unambiguous uppercase codes of requested length', () => {
  const code = generateJoinCode(8);
  assert.equal(code.length, 8);
  for (const ch of code) {
    assert.ok(JOIN_CODE_ALPHABET.includes(ch), `Unexpected char ${ch}`);
    assert.ok(!'0O1I'.includes(ch), `Ambiguous char ${ch} should be excluded`);
  }
});

test('generateJoinCode produces high-entropy unique codes', () => {
  const codes = new Set(Array.from({ length: 500 }, () => generateJoinCode(8)));
  assert.equal(codes.size, 500);
});

test('generateJoinCode rejects out-of-range lengths', () => {
  assert.throws(() => generateJoinCode(4), RangeError);
  assert.throws(() => generateJoinCode(20), RangeError);
});

test('normalizeJoinCode trims whitespace and uppercases input', () => {
  assert.equal(normalizeJoinCode('  ab34cd56  '), 'AB34CD56');
});

test('signupBodySchema normalizes email and rejects unknown privilege fields', () => {
  const ok = signupBodySchema.safeParse({
    email: '  Driver@Example.COM ',
    password: 'StrongPassword1',
  });
  assert.equal(ok.success, true);
  if (ok.success) {
    assert.equal(ok.data.email, 'driver@example.com');
  }

  const badExtra = signupBodySchema.safeParse({
    email: 'driver@example.com',
    password: 'StrongPassword1',
    role: 'admin',
  });
  assert.equal(badExtra.success, false);
});

test('joinTripBodySchema rejects punctuation and overly short codes', () => {
  assert.equal(joinTripBodySchema.safeParse({ joinCode: 'abc-123' }).success, false);
  assert.equal(joinTripBodySchema.safeParse({ joinCode: 'AB12' }).success, false);
  const ok = joinTripBodySchema.safeParse({ joinCode: ' abcd2345 ' });
  assert.equal(ok.success, true);
  if (ok.success) {
    assert.equal(ok.data.joinCode, 'ABCD2345');
  }
});

test('createTripBodySchema and tripIdParamSchema reject bad inputs', () => {
  assert.equal(createTripBodySchema.safeParse({ name: '   ' }).success, false);
  assert.equal(tripIdParamSchema.safeParse({ tripId: 'not-a-uuid' }).success, false);
  assert.equal(
    tripIdParamSchema.safeParse({ tripId: '550e8400-e29b-41d4-a716-446655440000' }).success,
    true,
  );
});

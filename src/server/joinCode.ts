import crypto from 'node:crypto';

/**
 * Unambiguous 32-character alphabet (omits 0, O, 1, I to prevent transcription mistakes).
 * With length 8, keyspace is 32^8 = 1,099,511,627,776 (~1.1 trillion) codes.
 */
export const JOIN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateJoinCode(length = 8): string {
  if (!Number.isInteger(length) || length < 6 || length > 16) {
    throw new RangeError('Join code length must be an integer between 6 and 16.');
  }

  const bytes = crypto.randomBytes(length);
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += JOIN_CODE_ALPHABET[bytes[i] % JOIN_CODE_ALPHABET.length];
  }
  return code;
}

export function normalizeJoinCode(raw: string): string {
  return raw.trim().toUpperCase();
}

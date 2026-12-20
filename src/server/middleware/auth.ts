import type { NextFunction, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { UserRepository } from '../../db/queries/users.ts';
import { extractAuthCookie } from '../cookies.ts';
import { UnauthorizedError } from '../errors.ts';
import type { AuthService } from '../services/authService.ts';
import type { RequestWithId } from './requestLogger.ts';

export interface AuthContext {
  userId: string;
  email: string;
  displayName: string;
  provider: 'jwt' | 'firebase';
}

export interface AuthenticatedRequest extends RequestWithId {
  auth?: AuthContext;
}

export type FirebaseTokenVerifier = (token: string) => Promise<DecodedIdToken>;

/**
 * Shared stateless Bearer token verifier reused by both HTTP routes and
 * Socket.IO handshake authentication. Supports HS256 JWTs issued by Stage 1
 * and Firebase ID tokens verified cryptographically via firebase-admin.
 */
export async function authenticateBearerToken(
  token: string,
  authService: AuthService,
  userRepo: UserRepository,
  verifyFirebaseToken?: FirebaseTokenVerifier,
): Promise<AuthContext> {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new UnauthorizedError('Empty authentication token.');
  }

  // 1. Primary path: stateless HS256 JWT issued by /api/auth/signup or /api/auth/login.
  try {
    const claims = authService.verifyJwt(trimmed);
    const user = await userRepo.findById(claims.userId);
    if (!user) {
      throw new UnauthorizedError('Invalid or expired authentication token.');
    }
    return {
      userId: user.id,
      email: user.email,
      displayName: user.displayName,
      provider: 'jwt',
    };
  } catch (jwtErr) {
    if (!verifyFirebaseToken) {
      throw jwtErr;
    }
  }

  // 2. Secondary path: Firebase ID token verified cryptographically via firebase-admin.
  try {
    const decoded = await verifyFirebaseToken(trimmed);
    const email = decoded.email?.trim().toLowerCase();
    if (!email) {
      throw new UnauthorizedError('Firebase token does not include an email address.');
    }
    const displayName =
      (typeof decoded.name === 'string' && decoded.name.trim()) ||
      email.split('@')[0] ||
      'Traveler';

    const user = await userRepo.upsertFirebaseUser(decoded.uid, email, displayName);
    return {
      userId: user.id,
      email: user.email,
      displayName: user.displayName,
      provider: 'firebase',
    };
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      throw err;
    }
    throw new UnauthorizedError('Invalid or expired authentication token.');
  }
}

export function createRequireAuth(
  authService: AuthService,
  userRepo: UserRepository,
  verifyFirebaseToken?: FirebaseTokenVerifier,
) {
  return async (
    req: AuthenticatedRequest,
    _res: Response,
    next: NextFunction,
  ): Promise<void> => {
    let token: string | null = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice('Bearer '.length).trim() || null;
    } else {
      token = extractAuthCookie(req.headers.cookie);
    }

    if (!token) {
      next(new UnauthorizedError('Authentication required. Please sign in.'));
      return;
    }

    try {
      req.auth = await authenticateBearerToken(
        token,
        authService,
        userRepo,
        verifyFirebaseToken,
      );
      next();
    } catch (error) {
      next(error);
    }
  };
}

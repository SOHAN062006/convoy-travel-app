import bcrypt from 'bcryptjs';
import jwt, { type SignOptions } from 'jsonwebtoken';
import type { AppConfig } from '../config.ts';
import type { PublicUser, UserRepository } from '../../db/queries/users.ts';
import { toPublicUser } from '../../db/queries/users.ts';
import { NotFoundError, UnauthorizedError } from '../errors.ts';
import type { LoginInput, SignupInput } from '../validators.ts';

export const JWT_ISSUER = 'convoy-api';

export interface AuthTokenPayload {
  sub: string;
  email: string;
  iss: string;
}

export interface AuthResult {
  token: string;
  user: PublicUser;
}

// Precomputed valid bcrypt hash used during login when an email is not found,
// keeping response timing closer to the real password verification path.
const DUMMY_PASSWORD_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKcEe.1s4M7gM8h4t8g0W7H8k2Q9V6rN1xQ2u';

export interface AuthService {
  signup(input: SignupInput): Promise<AuthResult>;
  login(input: LoginInput): Promise<AuthResult>;
  getProfile(userId: string): Promise<PublicUser>;
  verifyJwt(token: string): { userId: string; email: string };
}

export function createAuthService(userRepo: UserRepository, config: AppConfig): AuthService {
  function signToken(user: PublicUser): string {
    const signOptions: SignOptions = {
      algorithm: 'HS256',
      expiresIn: config.jwtExpiresIn as SignOptions['expiresIn'],
      issuer: JWT_ISSUER,
      subject: user.id,
    };
    return jwt.sign({ email: user.email }, config.jwtSecret, signOptions);
  }

  return {
    async signup(input: SignupInput): Promise<AuthResult> {
      const displayName = input.displayName?.trim() || input.email.split('@')[0] || 'Traveler';
      const passwordHash = await bcrypt.hash(input.password, config.bcryptRounds);
      const created = await userRepo.createUser({
        email: input.email,
        passwordHash,
        displayName,
      });
      const publicUser = toPublicUser(created);
      return {
        token: signToken(publicUser),
        user: publicUser,
      };
    },

    async login(input: LoginInput): Promise<AuthResult> {
      const user = await userRepo.findByEmail(input.email);
      const hashToCompare = user?.passwordHash ?? DUMMY_PASSWORD_HASH;
      const passwordMatches = await bcrypt.compare(input.password, hashToCompare);

      if (!user || !user.passwordHash || !passwordMatches) {
        throw new UnauthorizedError('Invalid email or password.');
      }

      const publicUser = toPublicUser(user);
      return {
        token: signToken(publicUser),
        user: publicUser,
      };
    },

    async getProfile(userId: string): Promise<PublicUser> {
      const user = await userRepo.findById(userId);
      if (!user) {
        throw new NotFoundError('User not found.');
      }
      return toPublicUser(user);
    },

    verifyJwt(token: string): { userId: string; email: string } {
      try {
        const decoded = jwt.verify(token, config.jwtSecret, {
          algorithms: ['HS256'],
          issuer: JWT_ISSUER,
        }) as AuthTokenPayload;

        if (!decoded || typeof decoded.sub !== 'string' || typeof decoded.email !== 'string') {
          throw new UnauthorizedError('Invalid or expired authentication token.');
        }

        return {
          userId: decoded.sub,
          email: decoded.email,
        };
      } catch (error) {
        if (error instanceof UnauthorizedError) {
          throw error;
        }
        throw new UnauthorizedError('Invalid or expired authentication token.');
      }
    },
  };
}

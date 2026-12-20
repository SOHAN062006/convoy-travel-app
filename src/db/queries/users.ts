import { eq } from 'drizzle-orm';
import { db } from '../index.ts';
import { users, type UserRow } from '../schema.ts';
import { ConflictError, DatabaseError, extractPgErrorCode } from '../../server/errors.ts';
import { logger } from '../../server/logger.ts';

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: Date;
}

export function toPublicUser(user: UserRow): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    createdAt: user.createdAt,
  };
}

export interface CreateUserParams {
  email: string;
  passwordHash: string;
  displayName: string;
}

export interface UserRepository {
  findByEmail(email: string): Promise<UserRow | null>;
  findById(id: string): Promise<UserRow | null>;
  createUser(params: CreateUserParams): Promise<UserRow>;
  upsertFirebaseUser(firebaseUid: string, email: string, displayName: string): Promise<UserRow>;
}

export const pgUserRepository: UserRepository = {
  async findByEmail(email: string): Promise<UserRow | null> {
    try {
      const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
      return user ?? null;
    } catch (error) {
      logger.error('db_find_user_by_email_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async findById(id: string): Promise<UserRow | null> {
    try {
      const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1);
      return user ?? null;
    } catch (error) {
      logger.error('db_find_user_by_id_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async createUser(params: CreateUserParams): Promise<UserRow> {
    try {
      const [created] = await db
        .insert(users)
        .values({
          email: params.email,
          passwordHash: params.passwordHash,
          displayName: params.displayName,
        })
        .returning();

      if (!created) {
        throw new DatabaseError('Failed to create user record.');
      }
      return created;
    } catch (error) {
      if (error instanceof DatabaseError) {
        throw error;
      }
      const { code } = extractPgErrorCode(error);
      if (code === '23505') {
        throw new ConflictError('An account with this email already exists.');
      }
      logger.error('db_create_user_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },

  async upsertFirebaseUser(
    firebaseUid: string,
    email: string,
    displayName: string,
  ): Promise<UserRow> {
    try {
      const [user] = await db
        .insert(users)
        .values({
          firebaseUid,
          email: email.trim().toLowerCase(),
          displayName,
        })
        .onConflictDoUpdate({
          target: users.firebaseUid,
          set: {
            email: email.trim().toLowerCase(),
            updatedAt: new Date(),
          },
        })
        .returning();

      if (!user) {
        throw new DatabaseError('Failed to synchronize user record.');
      }
      return user;
    } catch (error) {
      if (error instanceof DatabaseError) {
        throw error;
      }
      const { code } = extractPgErrorCode(error);
      if (code === '23505') {
        throw new ConflictError('An account with this email already exists.');
      }
      logger.error('db_upsert_firebase_user_failed', { error });
      throw new DatabaseError('Database query failed. Please try again later.', error);
    }
  },
};

import { z } from 'zod';
import { normalizeJoinCode } from './joinCode.ts';

const emailSchema = z
  .string({ error: 'Email is required' })
  .trim()
  .toLowerCase()
  .min(1, 'Email is required')
  .max(254, 'Email must be at most 254 characters')
  .email('Must be a valid email address');

// bcrypt silently truncates inputs longer than 72 bytes.
const passwordSchema = z
  .string({ error: 'Password is required' })
  .min(8, 'Password must be at least 8 characters')
  .max(72, 'Password must be at most 72 characters');

export const signupBodySchema = z
  .object({
    email: emailSchema,
    password: passwordSchema,
    displayName: z
      .string()
      .trim()
      .min(1, 'Display name cannot be empty')
      .max(80, 'Display name must be at most 80 characters')
      .optional(),
  })
  .strict();

export const loginBodySchema = z
  .object({
    email: emailSchema,
    password: z
      .string({ error: 'Password is required' })
      .min(1, 'Password is required')
      .max(72, 'Password must be at most 72 characters'),
  })
  .strict();

export const createTripBodySchema = z
  .object({
    name: z
      .string({ error: 'Trip name is required' })
      .trim()
      .min(1, 'Trip name is required')
      .max(120, 'Trip name must be at most 120 characters'),
    description: z
      .string()
      .trim()
      .max(1000, 'Description must be at most 1000 characters')
      .optional(),
  })
  .strict();

export const joinTripBodySchema = z
  .object({
    joinCode: z
      .string({ error: 'Join code is required' })
      .transform(normalizeJoinCode)
      .pipe(
        z
          .string()
          .min(6, 'Join code must be at least 6 characters')
          .max(16, 'Join code must be at most 16 characters')
          .regex(/^[A-Z0-9]+$/, 'Join code must contain only letters and numbers'),
      ),
  })
  .strict();

export const tripIdParamSchema = z.object({
  tripId: z.string().uuid('Invalid trip ID format'),
});

const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

const locationTimestampSchema = z
  .union([z.string().trim().min(1), z.number().finite()])
  .transform((val, ctx): Date => {
    const parsed = new Date(val);
    if (Number.isNaN(parsed.getTime())) {
      ctx.addIssue({ code: 'custom', message: 'timestamp must be a valid ISO date or epoch ms' });
      return z.NEVER;
    }
    if (parsed.getTime() > Date.now() + MAX_FUTURE_SKEW_MS) {
      ctx.addIssue({ code: 'custom', message: 'timestamp cannot be far in the future' });
      return z.NEVER;
    }
    return parsed;
  });

export const socketTripPayloadSchema = z
  .object({
    tripId: z.string().uuid('Invalid trip ID format'),
  })
  .strict();

export const locationUpdatePayloadSchema = z
  .object({
    tripId: z.string().uuid('Invalid trip ID format'),
    lat: z
      .number({ error: 'lat must be a number' })
      .finite('lat must be a finite number')
      .min(-90, 'lat must be between -90 and 90')
      .max(90, 'lat must be between -90 and 90'),
    lng: z
      .number({ error: 'lng must be a number' })
      .finite('lng must be a finite number')
      .min(-180, 'lng must be between -180 and 180')
      .max(180, 'lng must be between -180 and 180'),
    timestamp: locationTimestampSchema,
  })
  .strict();

const MAX_SDP_LENGTH = 64 * 1024;
const MAX_ICE_CANDIDATE_LENGTH = 4 * 1024;

export const voiceSignalDataSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('offer'),
      sdp: z.string().min(1, 'SDP offer cannot be empty').max(MAX_SDP_LENGTH, 'SDP offer is too large'),
    })
    .strict(),
  z
    .object({
      type: z.literal('answer'),
      sdp: z.string().min(1, 'SDP answer cannot be empty').max(MAX_SDP_LENGTH, 'SDP answer is too large'),
    })
    .strict(),
  z
    .object({
      type: z.literal('ice-candidate'),
      candidate: z
        .object({
          candidate: z.string().max(MAX_ICE_CANDIDATE_LENGTH, 'ICE candidate is too large'),
          sdpMid: z.string().max(64).nullable().optional(),
          sdpMLineIndex: z.number().int().min(0).max(64).nullable().optional(),
          usernameFragment: z.string().max(256).nullable().optional(),
        })
        .strict(),
    })
    .strict(),
]);

export const voiceSignalPayloadSchema = z
  .object({
    tripId: z.string().uuid('Invalid trip ID format'),
    targetUserId: z.string().uuid('Invalid target user ID format'),
    signal: voiceSignalDataSchema,
  })
  .strict();

export const voicePttPayloadSchema = z
  .object({
    tripId: z.string().uuid('Invalid trip ID format'),
    talking: z.boolean({ error: 'talking must be a boolean' }),
  })
  .strict();

export const chatSendPayloadSchema = z
  .object({
    tripId: z.string().uuid('Invalid trip ID format'),
    text: z
      .string({ error: 'Message text is required' })
      .trim()
      .min(1, 'Message cannot be empty')
      .max(500, 'Message must be at most 500 characters'),
    clientMessageId: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

export const importBaselineBodySchema = z
  .object({
    waypoints: z
      .array(
        z
          .object({
            lat: z.number().finite().min(-90, 'lat must be between -90 and 90').max(90, 'lat must be between -90 and 90'),
            lng: z.number().finite().min(-180, 'lng must be between -180 and 180').max(180, 'lng must be between -180 and 180'),
          })
          .strict(),
      )
      .min(1, 'At least one waypoint is required')
      .max(20, 'At most 20 waypoints are allowed per request'),
    precision: z.number().int().min(4).max(8).optional(),
    searchRadiusMeters: z.number().finite().min(500).max(15_000).optional(),
  })
  .strict();

export type SignupInput = z.infer<typeof signupBodySchema>;
export type LoginInput = z.infer<typeof loginBodySchema>;
export type CreateTripInput = z.infer<typeof createTripBodySchema>;
export type JoinTripInput = z.infer<typeof joinTripBodySchema>;
export type LocationUpdateInput = z.infer<typeof locationUpdatePayloadSchema>;
export type VoiceSignalData = z.infer<typeof voiceSignalDataSchema>;
export type VoiceSignalInput = z.infer<typeof voiceSignalPayloadSchema>;
export type ImportBaselineInput = z.infer<typeof importBaselineBodySchema>;

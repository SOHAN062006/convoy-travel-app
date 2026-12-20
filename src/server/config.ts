import crypto from 'node:crypto';

export interface AppConfig {
  port: number;
  nodeEnv: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  bcryptRounds: number;
  joinCodeLength: number;
  allowedOrigins: string[];
  authRateLimitWindowMs: number;
  authRateLimitMax: number;
  locationMinIntervalMs: number;
  voiceMaxParticipants: number;
  stunUrls: string[];
  turnUrls: string[];
  turnUsername: string;
  turnCredential: string;
  segmentGeohashPrecision: number;
  openCellIdApiKey: string;
  confirmationThreshold: number;
  deadZoneRollingWindowDays: number;
  deadZoneDemotionWindowDays: number;
  deadZoneValidationIntervalMs: number;
  deadZoneWarningLookaheadMeters: number;
  deadZoneWarningCooldownMs: number;
  deadZoneIncludeEstimatedWarnings: boolean;
  ephemeralJwtSecret: boolean;
}

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

const DEFAULT_STUN_URLS = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
];

export function buildIceServers(config: Pick<AppConfig, 'stunUrls' | 'turnUrls' | 'turnUsername' | 'turnCredential'>): {
  iceServers: IceServerConfig[];
  turnConfigured: boolean;
} {
  const iceServers: IceServerConfig[] = [];

  if (config.stunUrls.length > 0) {
    iceServers.push({ urls: config.stunUrls });
  }

  const turnConfigured =
    config.turnUrls.length > 0 &&
    config.turnUsername.length > 0 &&
    config.turnCredential.length > 0;

  if (turnConfigured) {
    iceServers.push({
      urls: config.turnUrls,
      username: config.turnUsername,
      credential: config.turnCredential,
    });
  }

  return { iceServers, turnConfigured };
}

const fallbackJwtSecret = crypto.randomBytes(32).toString('hex');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = env['NODE_ENV'] ?? 'development';
  const portRaw = Number.parseInt(env['PORT'] ?? '3000', 10);
  const port = Number.isFinite(portRaw) && portRaw > 0 && portRaw <= 65535 ? portRaw : 3000;

  const envJwtSecret = env['JWT_SECRET']?.trim();
  const ephemeralJwtSecret = !envJwtSecret;
  const jwtSecret = envJwtSecret || fallbackJwtSecret;

  const jwtExpiresIn = env['JWT_EXPIRES_IN']?.trim() || '7d';

  const bcryptRaw = Number.parseInt(env['BCRYPT_ROUNDS'] ?? '12', 10);
  const minRounds = nodeEnv === 'test' ? 4 : 10;
  const bcryptRounds =
    Number.isFinite(bcryptRaw) && bcryptRaw >= minRounds && bcryptRaw <= 15 ? bcryptRaw : 12;

  const joinCodeLenRaw = Number.parseInt(env['JOIN_CODE_LENGTH'] ?? '8', 10);
  const joinCodeLength =
    Number.isFinite(joinCodeLenRaw) && joinCodeLenRaw >= 6 && joinCodeLenRaw <= 12
      ? joinCodeLenRaw
      : 8;

  const allowedOrigins = (env['ALLOWED_ORIGINS'] ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const authRateLimitWindowMsRaw = Number.parseInt(
    env['AUTH_RATE_LIMIT_WINDOW_MS'] ?? String(15 * 60 * 1000),
    10,
  );
  const authRateLimitWindowMs =
    Number.isFinite(authRateLimitWindowMsRaw) && authRateLimitWindowMsRaw > 0
      ? authRateLimitWindowMsRaw
      : 15 * 60 * 1000;

  const authRateLimitMaxRaw = Number.parseInt(env['AUTH_RATE_LIMIT_MAX'] ?? '20', 10);
  const authRateLimitMax =
    Number.isFinite(authRateLimitMaxRaw) && authRateLimitMaxRaw > 0 ? authRateLimitMaxRaw : 20;

  const locationMinIntervalMsRaw = Number.parseInt(
    env['LOCATION_MIN_INTERVAL_MS'] ?? '2500',
    10,
  );
  const locationMinIntervalMs =
    Number.isFinite(locationMinIntervalMsRaw) && locationMinIntervalMsRaw >= 0
      ? locationMinIntervalMsRaw
      : 2500;

  // Voice-only participant cap (never applied to trip membership or location sharing).
  const voiceMaxRaw = Number.parseInt(env['VOICE_MAX_PARTICIPANTS'] ?? '6', 10);
  const voiceMaxParticipants =
    Number.isFinite(voiceMaxRaw) && voiceMaxRaw >= 2 && voiceMaxRaw <= 32 ? voiceMaxRaw : 6;

  const stunUrlsRaw = (env['STUN_URLS'] ?? '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);
  const stunUrls = stunUrlsRaw.length > 0 ? stunUrlsRaw : DEFAULT_STUN_URLS;

  const turnUrls = (env['TURN_URLS'] ?? '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);
  const turnUsername = env['TURN_USERNAME']?.trim() ?? '';
  const turnCredential = env['TURN_CREDENTIAL']?.trim() ?? '';

  const segPrecRaw = Number.parseInt(env['SEGMENT_GEOHASH_PRECISION'] ?? '6', 10);
  const segmentGeohashPrecision =
    Number.isFinite(segPrecRaw) && segPrecRaw >= 4 && segPrecRaw <= 8 ? segPrecRaw : 6;
  const openCellIdApiKey = env['OPENCELLID_API_KEY']?.trim() ?? '';

  const confirmThreshRaw = Number.parseInt(env['CONFIRMATION_THRESHOLD'] ?? '3', 10);
  const confirmationThreshold =
    Number.isFinite(confirmThreshRaw) && confirmThreshRaw >= 1 && confirmThreshRaw <= 100
      ? confirmThreshRaw
      : 3;

  const rollingDaysRaw = Number.parseInt(env['DEADZONE_ROLLING_WINDOW_DAYS'] ?? '90', 10);
  const deadZoneRollingWindowDays =
    Number.isFinite(rollingDaysRaw) && rollingDaysRaw >= 1 && rollingDaysRaw <= 365
      ? rollingDaysRaw
      : 90;

  const demotionDaysRaw = Number.parseInt(env['DEADZONE_DEMOTION_WINDOW_DAYS'] ?? '180', 10);
  const deadZoneDemotionWindowDays =
    Number.isFinite(demotionDaysRaw) && demotionDaysRaw >= deadZoneRollingWindowDays && demotionDaysRaw <= 730
      ? demotionDaysRaw
      : Math.max(180, deadZoneRollingWindowDays);

  const valIntervalRaw = Number.parseInt(
    env['DEADZONE_VALIDATION_INTERVAL_MS'] ?? String(24 * 60 * 60 * 1000),
    10,
  );
  const deadZoneValidationIntervalMs =
    Number.isFinite(valIntervalRaw) && valIntervalRaw >= 0
      ? valIntervalRaw
      : 24 * 60 * 60 * 1000;

  const lookaheadRaw = Number.parseInt(env['DEADZONE_WARNING_LOOKAHEAD_METERS'] ?? '2500', 10);
  const deadZoneWarningLookaheadMeters =
    Number.isFinite(lookaheadRaw) && lookaheadRaw >= 500 && lookaheadRaw <= 10_000
      ? lookaheadRaw
      : 2500;

  const cooldownRaw = Number.parseInt(
    env['DEADZONE_WARNING_COOLDOWN_MS'] ?? String(15 * 60 * 1000),
    10,
  );
  const deadZoneWarningCooldownMs =
    Number.isFinite(cooldownRaw) && cooldownRaw >= 0 ? cooldownRaw : 15 * 60 * 1000;

  const deadZoneIncludeEstimatedWarnings =
    (env['DEADZONE_INCLUDE_ESTIMATED_WARNINGS'] ?? 'true').trim().toLowerCase() !== 'false';

  return {
    port,
    nodeEnv,
    jwtSecret,
    jwtExpiresIn,
    bcryptRounds,
    joinCodeLength,
    allowedOrigins,
    authRateLimitWindowMs,
    authRateLimitMax,
    locationMinIntervalMs,
    voiceMaxParticipants,
    stunUrls,
    turnUrls,
    turnUsername,
    turnCredential,
    segmentGeohashPrecision,
    openCellIdApiKey,
    confirmationThreshold,
    deadZoneRollingWindowDays,
    deadZoneDemotionWindowDays,
    deadZoneValidationIntervalMs,
    deadZoneWarningLookaheadMeters,
    deadZoneWarningCooldownMs,
    deadZoneIncludeEstimatedWarnings,
    ephemeralJwtSecret,
  };
}

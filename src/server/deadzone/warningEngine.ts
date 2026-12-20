import { encodeGeohash, haversineDistanceMeters, type LatLng } from './geohash.ts';

const EARTH_RADIUS_METERS = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export interface LocationPing extends LatLng {
  timestamp: Date;
}

/**
 * Initial great-circle bearing from `from` to `to` in degrees [0, 360).
 */
export function computeBearingDegrees(from: LatLng, to: LatLng): number {
  const lat1 = from.lat * DEG_TO_RAD;
  const lat2 = to.lat * DEG_TO_RAD;
  const dLng = (to.lng - from.lng) * DEG_TO_RAD;

  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  const bearing = Math.atan2(y, x) * RAD_TO_DEG;
  return (bearing + 360) % 360;
}

/**
 * Projects a coordinate forward along a great-circle bearing by `distanceMeters`.
 */
export function projectPoint(
  origin: LatLng,
  bearingDegrees: number,
  distanceMeters: number,
): LatLng {
  const angularDist = distanceMeters / EARTH_RADIUS_METERS;
  const bearing = bearingDegrees * DEG_TO_RAD;
  const lat1 = origin.lat * DEG_TO_RAD;
  const lng1 = origin.lng * DEG_TO_RAD;

  const sinLat2 =
    Math.sin(lat1) * Math.cos(angularDist) +
    Math.cos(lat1) * Math.sin(angularDist) * Math.cos(bearing);
  const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat2)));

  const y = Math.sin(bearing) * Math.sin(angularDist) * Math.cos(lat1);
  const x = Math.cos(angularDist) - Math.sin(lat1) * Math.sin(lat2);
  const lng2 = lng1 + Math.atan2(y, x);

  const normalizedLng = ((((lng2 * RAD_TO_DEG) + 540) % 360) - 180);
  return {
    lat: lat2 * RAD_TO_DEG,
    lng: normalizedLng,
  };
}

/**
 * Estimates heading from a driver's recent pings.
 * Returns `null` when there are fewer than 2 pings or displacement is below
 * `minDisplacementMeters` (prevents stationary GPS drift from firing false lookahead warnings).
 */
export function estimateHeadingFromHistory(
  pings: LocationPing[],
  minDisplacementMeters = 15,
): number | null {
  if (pings.length < 2) {
    return null;
  }

  const latest = pings[pings.length - 1];
  // Walk backwards to pick the most recent anchor far enough away to yield a stable heading.
  for (let i = pings.length - 2; i >= 0; i -= 1) {
    const candidate = pings[i];
    if (haversineDistanceMeters(candidate, latest) >= minDisplacementMeters) {
      return Math.round(computeBearingDegrees(candidate, latest) * 10) / 10;
    }
  }

  return null;
}

export interface UpcomingSegmentRef {
  geohash: string;
  distanceMeters: number;
}

/**
 * Samples forward along `headingDegrees` up to `lookaheadMeters` and returns
 * ordered, deduplicated upcoming geohash cells (excluding the cell the user is currently inside).
 */
export function getUpcomingSegmentGeohashes(
  origin: LatLng,
  headingDegrees: number,
  lookaheadMeters = 2500,
  precision = 6,
  stepMeters = 250,
): UpcomingSegmentRef[] {
  const currentGeohash = encodeGeohash(origin.lat, origin.lng, precision);
  const seen = new Set<string>([currentGeohash]);
  const upcoming: UpcomingSegmentRef[] = [];

  const safeStep = Math.max(100, stepMeters);
  for (let dist = safeStep; dist <= lookaheadMeters; dist += safeStep) {
    const pt = projectPoint(origin, headingDegrees, dist);
    const hash = encodeGeohash(pt.lat, pt.lng, precision);
    if (seen.has(hash)) {
      continue;
    }
    seen.add(hash);
    upcoming.push({ geohash: hash, distanceMeters: dist });
  }

  // Ensure exact lookahead endpoint is checked too.
  if (lookaheadMeters > 0 && lookaheadMeters % safeStep !== 0) {
    const pt = projectPoint(origin, headingDegrees, lookaheadMeters);
    const hash = encodeGeohash(pt.lat, pt.lng, precision);
    if (!seen.has(hash)) {
      upcoming.push({ geohash: hash, distanceMeters: Math.round(lookaheadMeters) });
    }
  }

  return upcoming;
}

/**
 * Bounded per-member ping ring buffer used for heading estimation.
 * Automatically cleared on room leave/disconnect/eviction.
 */
export class LocationHistoryTracker {
  private readonly buffers = new Map<string, LocationPing[]>();

  constructor(private readonly maxPings = 5) {}

  record(key: string, ping: LocationPing): LocationPing[] {
    const list = this.buffers.get(key) ?? [];
    list.push(ping);
    if (list.length > this.maxPings) {
      list.splice(0, list.length - this.maxPings);
    }
    this.buffers.set(key, list);
    return list;
  }

  clearKey(key: string): void {
    this.buffers.delete(key);
  }

  clearForTrip(tripId: string): void {
    const suffix = `:${tripId}`;
    for (const key of this.buffers.keys()) {
      if (key.endsWith(suffix)) {
        this.buffers.delete(key);
      }
    }
  }
}

/**
 * Cooldown tracker preventing duplicate warnings for the same `(tripId, userId, geohash)`.
 * Multi-instance hook: replace with Redis `SET key 1 PX cooldownMs NX` across replicas.
 */
export class WarningCooldownTracker {
  private readonly lastWarnedAt = new Map<string, number>();

  constructor(private readonly cooldownMs: number) {}

  shouldWarn(key: string, nowMs = Date.now()): boolean {
    if (this.cooldownMs <= 0) {
      this.lastWarnedAt.set(key, nowMs);
      return true;
    }
    const prev = this.lastWarnedAt.get(key);
    if (prev !== undefined && nowMs - prev < this.cooldownMs) {
      return false;
    }
    this.lastWarnedAt.set(key, nowMs);
    return true;
  }

  prune(nowMs = Date.now()): void {
    const ttl = Math.max(this.cooldownMs, 60_000);
    for (const [key, ts] of this.lastWarnedAt.entries()) {
      if (nowMs - ts >= ttl) {
        this.lastWarnedAt.delete(key);
      }
    }
  }

  clearPrefix(prefix: string): void {
    for (const key of this.lastWarnedAt.keys()) {
      if (key.startsWith(prefix)) {
        this.lastWarnedAt.delete(key);
      }
    }
  }
}

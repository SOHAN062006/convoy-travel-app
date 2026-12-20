const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface GeohashBounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  centerLat: number;
  centerLng: number;
}

export interface RouteSegmentCell extends GeohashBounds {
  geohash: string;
  precision: number;
}

function assertValidLatLng(lat: number, lng: number): void {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new RangeError(`Invalid latitude: ${lat}. Must be between -90 and 90.`);
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw new RangeError(`Invalid longitude: ${lng}. Must be between -180 and 180.`);
  }
}

/**
 * Encodes a lat/lng coordinate into a deterministic Base32 geohash string.
 * Precision 6 yields roughly 1.2 km × 0.6 km cells — well-suited to grouping
 * road-stretch reports across independent trips using a standard B-tree index.
 */
export function encodeGeohash(lat: number, lng: number, precision = 6): string {
  assertValidLatLng(lat, lng);
  if (!Number.isInteger(precision) || precision < 1 || precision > 12) {
    throw new RangeError(`Invalid geohash precision: ${precision}. Must be integer 1..12.`);
  }

  let latMin = -90;
  let latMax = 90;
  let lngMin = -180;
  let lngMax = 180;

  let isEven = true;
  let bit = 0;
  let ch = 0;
  let hash = '';

  while (hash.length < precision) {
    if (isEven) {
      const mid = (lngMin + lngMax) / 2;
      if (lng >= mid) {
        ch = (ch << 1) | 1;
        lngMin = mid;
      } else {
        ch = ch << 1;
        lngMax = mid;
      }
    } else {
      const mid = (latMin + latMax) / 2;
      if (lat >= mid) {
        ch = (ch << 1) | 1;
        latMin = mid;
      } else {
        ch = ch << 1;
        latMax = mid;
      }
    }

    isEven = !isEven;
    bit += 1;

    if (bit === 5) {
      hash += BASE32[ch];
      bit = 0;
      ch = 0;
    }
  }

  return hash;
}

/**
 * Decodes a Base32 geohash string into its bounding box and center coordinate.
 */
export function decodeGeohashBounds(geohash: string): GeohashBounds {
  const normalized = geohash.trim().toLowerCase();
  if (!normalized) {
    throw new RangeError('Geohash cannot be empty.');
  }

  let latMin = -90;
  let latMax = 90;
  let lngMin = -180;
  let lngMax = 180;
  let isEven = true;

  for (const char of normalized) {
    const idx = BASE32.indexOf(char);
    if (idx === -1) {
      throw new RangeError(`Invalid geohash character: "${char}".`);
    }

    for (let mask = 16; mask >= 1; mask >>= 1) {
      if (isEven) {
        const mid = (lngMin + lngMax) / 2;
        if ((idx & mask) !== 0) {
          lngMin = mid;
        } else {
          lngMax = mid;
        }
      } else {
        const mid = (latMin + latMax) / 2;
        if ((idx & mask) !== 0) {
          latMin = mid;
        } else {
          latMax = mid;
        }
      }
      isEven = !isEven;
    }
  }

  return {
    minLat: latMin,
    maxLat: latMax,
    minLng: lngMin,
    maxLng: lngMax,
    centerLat: (latMin + latMax) / 2,
    centerLng: (lngMin + lngMax) / 2,
  };
}

const EARTH_RADIUS_METERS = 6_371_000;

export function haversineDistanceMeters(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Converts a polyline of waypoints into an ordered, deduplicated list of fixed-size
 * geohash cells. Interpolates between consecutive waypoints so long highway legs
 * never skip intermediate segments.
 */
export function segmentRoute(
  waypoints: LatLng[],
  precision = 6,
  stepMeters = 250,
): RouteSegmentCell[] {
  if (waypoints.length === 0) {
    return [];
  }

  const seen = new Set<string>();
  const cells: RouteSegmentCell[] = [];

  const pushPoint = (point: LatLng) => {
    const geohash = encodeGeohash(point.lat, point.lng, precision);
    if (seen.has(geohash)) {
      return;
    }
    seen.add(geohash);
    cells.push({
      geohash,
      precision,
      ...decodeGeohashBounds(geohash),
    });
  };

  pushPoint(waypoints[0]);

  for (let i = 1; i < waypoints.length; i += 1) {
    const prev = waypoints[i - 1];
    const curr = waypoints[i];
    assertValidLatLng(curr.lat, curr.lng);

    const distance = haversineDistanceMeters(prev, curr);
    const steps = Math.max(1, Math.ceil(distance / Math.max(50, stepMeters)));

    for (let s = 1; s <= steps; s += 1) {
      const t = s / steps;
      pushPoint({
        lat: prev.lat + (curr.lat - prev.lat) * t,
        lng: prev.lng + (curr.lng - prev.lng) * t,
      });
    }
  }

  return cells;
}

export function buildSegmentCellFromPoint(
  lat: number,
  lng: number,
  precision = 6,
): RouteSegmentCell {
  const geohash = encodeGeohash(lat, lng, precision);
  return {
    geohash,
    precision,
    ...decodeGeohashBounds(geohash),
  };
}

import type { DeadZoneRepository } from '../../db/queries/deadzone.ts';
import type { SegmentClassification } from '../../db/schema.ts';
import {
  haversineDistanceMeters,
  segmentRoute,
  type LatLng,
  type RouteSegmentCell,
} from './geohash.ts';
import type { BoundingBox, CellTower, CellTowerProvider } from './opencellid.ts';

export const OPENCELLID_HEURISTIC_SOURCE = 'opencellid_heuristic';

export interface HeuristicClassification {
  classification: SegmentClassification;
  nearbyTowerCount: number;
  nearestTowerDistanceMeters: number | null;
  confidence: number;
  isConfirmed: false;
  source: string;
}

export interface ImportBaselineOptions {
  precision?: number;
  searchRadiusMeters?: number;
  stepMeters?: number;
  source?: string;
}

export interface ImportedSegmentResult {
  segmentId: string;
  geohash: string;
  classification: SegmentClassification;
  nearbyTowerCount: number;
  nearestTowerDistanceMeters: number | null;
  confidence: number;
  source: string;
  isConfirmed: false;
}

export interface ImportBaselineSummary {
  segmentsProcessed: number;
  estimatedDeadZones: number;
  likelyCovered: number;
  towersExamined: number;
  searchRadiusMeters: number;
  source: string;
  results: ImportedSegmentResult[];
}

/**
 * Pure heuristic classifier estimating signal coverage around a segment cell
 * from crowdsourced cell tower locations. Always marks `isConfirmed: false`
 * so Stage 5 treats this strictly as a heuristic baseline, never confirmed truth.
 */
export function classifySegmentFromTowers(
  cell: RouteSegmentCell,
  towers: CellTower[],
  searchRadiusMeters = 5000,
  source = OPENCELLID_HEURISTIC_SOURCE,
): HeuristicClassification {
  const center: LatLng = { lat: cell.centerLat, lng: cell.centerLng };

  let nearbyTowerCount = 0;
  let nearestTowerDistanceMeters: number | null = null;

  for (const tower of towers) {
    const dist = haversineDistanceMeters(center, { lat: tower.lat, lng: tower.lng });
    if (dist <= searchRadiusMeters) {
      nearbyTowerCount += 1;
      if (nearestTowerDistanceMeters === null || dist < nearestTowerDistanceMeters) {
        nearestTowerDistanceMeters = Math.round(dist);
      }
    }
  }

  // Conservative heuristic thresholds (Stage 5 validates with real independent dropouts).
  if (nearbyTowerCount === 0) {
    return {
      classification: 'estimated_dead_zone',
      nearbyTowerCount: 0,
      nearestTowerDistanceMeters: null,
      confidence: 0.6,
      isConfirmed: false,
      source,
    };
  }

  if (nearbyTowerCount === 1 && (nearestTowerDistanceMeters ?? 0) > 3000) {
    return {
      classification: 'estimated_dead_zone',
      nearbyTowerCount,
      nearestTowerDistanceMeters,
      confidence: 0.4,
      isConfirmed: false,
      source,
    };
  }

  const confidence = Math.min(0.7, Math.round((0.35 + nearbyTowerCount * 0.05) * 100) / 100);
  return {
    classification: 'likely_covered',
    nearbyTowerCount,
    nearestTowerDistanceMeters,
    confidence,
    isConfirmed: false,
    source,
  };
}

function expandBoundingBox(cells: RouteSegmentCell[], radiusMeters: number): BoundingBox {
  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  let minLng = Number.POSITIVE_INFINITY;
  let maxLng = Number.NEGATIVE_INFINITY;

  for (const c of cells) {
    if (c.minLat < minLat) minLat = c.minLat;
    if (c.maxLat > maxLat) maxLat = c.maxLat;
    if (c.minLng < minLng) minLng = c.minLng;
    if (c.maxLng > maxLng) maxLng = c.maxLng;
  }

  const midLat = (minLat + maxLat) / 2;
  const latPad = radiusMeters / 111_320;
  const lngPad = radiusMeters / (111_320 * Math.max(0.2, Math.cos((midLat * Math.PI) / 180)));

  return {
    minLat: Math.max(-90, minLat - latPad),
    maxLat: Math.min(90, maxLat + latPad),
    minLng: Math.max(-180, minLng - lngPad),
    maxLng: Math.min(180, maxLng + lngPad),
  };
}

/**
 * Segments a route polyline into fixed-size geohash cells, queries the cell
 * tower provider once for the padded corridor bounding box, classifies each
 * segment heuristically, and upserts both segments and estimates into Postgres.
 */
export async function importHeuristicBaselineForRoute(
  waypoints: LatLng[],
  provider: CellTowerProvider,
  repo: DeadZoneRepository,
  options: ImportBaselineOptions = {},
): Promise<ImportBaselineSummary> {
  const precision = options.precision ?? 6;
  const searchRadiusMeters = options.searchRadiusMeters ?? 5000;
  const stepMeters = options.stepMeters ?? 250;
  const source = options.source ?? OPENCELLID_HEURISTIC_SOURCE;

  const cells = segmentRoute(waypoints, precision, stepMeters);
  if (cells.length === 0) {
    return {
      segmentsProcessed: 0,
      estimatedDeadZones: 0,
      likelyCovered: 0,
      towersExamined: 0,
      searchRadiusMeters,
      source,
      results: [],
    };
  }

  const corridorBbox = expandBoundingBox(cells, searchRadiusMeters);
  const towers = await provider.fetchTowersInBbox(corridorBbox);

  let estimatedDeadZones = 0;
  let likelyCovered = 0;
  const results: ImportedSegmentResult[] = [];

  for (const cell of cells) {
    const segment = await repo.upsertSegment(cell);
    const estimateData = classifySegmentFromTowers(cell, towers, searchRadiusMeters, source);

    await repo.upsertSegmentEstimate({
      segmentId: segment.id,
      source: estimateData.source,
      classification: estimateData.classification,
      nearbyTowerCount: estimateData.nearbyTowerCount,
      searchRadiusMeters,
      nearestTowerDistanceMeters: estimateData.nearestTowerDistanceMeters,
      confidence: estimateData.confidence,
      isConfirmed: false,
    });

    if (estimateData.classification === 'estimated_dead_zone') {
      estimatedDeadZones += 1;
    } else {
      likelyCovered += 1;
    }

    results.push({
      segmentId: segment.id,
      geohash: cell.geohash,
      classification: estimateData.classification,
      nearbyTowerCount: estimateData.nearbyTowerCount,
      nearestTowerDistanceMeters: estimateData.nearestTowerDistanceMeters,
      confidence: estimateData.confidence,
      source: estimateData.source,
      isConfirmed: false,
    });
  }

  return {
    segmentsProcessed: cells.length,
    estimatedDeadZones,
    likelyCovered,
    towersExamined: towers.length,
    searchRadiusMeters,
    source,
    results,
  };
}

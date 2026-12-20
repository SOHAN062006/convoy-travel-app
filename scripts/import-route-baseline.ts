import 'dotenv/config';
import fs from 'node:fs/promises';
import { z } from 'zod';
import { closePool } from '../src/db/index.ts';
import { pgDeadZoneRepository } from '../src/db/queries/deadzone.ts';
import { loadConfig } from '../src/server/config.ts';
import type { LatLng } from '../src/server/deadzone/geohash.ts';
import { importHeuristicBaselineForRoute } from '../src/server/deadzone/heuristicImporter.ts';
import {
  createOpenCellIdProvider,
  type CellTower,
  type CellTowerProvider,
} from '../src/server/deadzone/opencellid.ts';

// Built-in sample route: Highway 1 near Big Sur, CA (known mix of town coverage & rural canyon gaps).
const SAMPLE_BIG_SUR_ROUTE: LatLng[] = [
  { lat: 36.2704, lng: -121.8081 }, // Big Sur Village
  { lat: 36.2465, lng: -121.7735 },
  { lat: 36.215, lng: -121.741 },
  { lat: 36.185, lng: -121.698 },
  { lat: 36.1612, lng: -121.6716 }, // Esalen / canyon stretch
];

const SAMPLE_TOWERS: CellTower[] = [
  { id: 'sample-tower-1', lat: 36.2712, lng: -121.809, radio: 'LTE', rangeMeters: 2500 },
  { id: 'sample-tower-2', lat: 36.2665, lng: -121.802, radio: 'NR', rangeMeters: 1800 },
  { id: 'sample-tower-3', lat: 36.192, lng: -121.735, radio: 'UMTS', rangeMeters: 3000 },
];

const routeFileSchema = z
  .array(
    z.object({
      lat: z.number().finite().min(-90).max(90),
      lng: z.number().finite().min(-180).max(180),
    }),
  )
  .min(1);

function getArgValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  return args[index + 1];
}

function createSampleProvider(): CellTowerProvider {
  return {
    async fetchTowersInBbox(bbox) {
      return SAMPLE_TOWERS.filter(
        (t) =>
          t.lat >= bbox.minLat &&
          t.lat <= bbox.maxLat &&
          t.lng >= bbox.minLng &&
          t.lng <= bbox.maxLng,
      );
    },
  };
}

async function loadWaypoints(routePath: string | undefined): Promise<LatLng[]> {
  if (!routePath) {
    return SAMPLE_BIG_SUR_ROUTE;
  }
  const rawText = await fs.readFile(routePath, 'utf8');
  const parsed: unknown = JSON.parse(rawText);
  return routeFileSchema.parse(parsed);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const useSample = args.includes('--sample');
  const routePath = getArgValue(args, '--route');
  const precisionArg = getArgValue(args, '--precision');
  const radiusArg = getArgValue(args, '--radius');

  const config = loadConfig();
  const precision = precisionArg ? Number(precisionArg) : config.segmentGeohashPrecision;
  const searchRadiusMeters = radiusArg ? Number(radiusArg) : 5000;

  if (!Number.isInteger(precision) || precision < 4 || precision > 8) {
    throw new Error('Invalid --precision value. Must be an integer between 4 and 8.');
  }
  if (!Number.isFinite(searchRadiusMeters) || searchRadiusMeters < 500 || searchRadiusMeters > 25_000) {
    throw new Error('Invalid --radius value. Must be between 500 and 25000 meters.');
  }

  const waypoints = await loadWaypoints(routePath);
  const provider = useSample
    ? createSampleProvider()
    : createOpenCellIdProvider({ apiKey: config.openCellIdApiKey ?? '' });

  const summary = await importHeuristicBaselineForRoute(waypoints, provider, pgDeadZoneRepository, {
    precision,
    searchRadiusMeters,
    source: useSample ? 'opencellid_heuristic_sample' : undefined,
  });

  console.log(
    JSON.stringify(
      {
        mode: useSample ? 'sample' : 'opencellid_live',
        precision,
        searchRadiusMeters: summary.searchRadiusMeters,
        source: summary.source,
        segmentsProcessed: summary.segmentsProcessed,
        estimatedDeadZones: summary.estimatedDeadZones,
        likelyCovered: summary.likelyCovered,
        towersExamined: summary.towersExamined,
        sampleSegments: summary.results.slice(0, 6),
      },
      null,
      2,
    ),
  );
}

main()
  .catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Baseline import failed: ${message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });

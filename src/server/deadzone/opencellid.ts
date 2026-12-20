import { z } from 'zod';

export interface CellTower {
  id: string;
  lat: number;
  lng: number;
  radio?: string;
  rangeMeters?: number;
  samples?: number;
}

export interface BoundingBox {
  minLat: number;
  minLng: number;
  maxLat: number;
  maxLng: number;
}

export interface CellTowerProvider {
  fetchTowersInBbox(bbox: BoundingBox): Promise<CellTower[]>;
}

const openCellIdCellSchema = z.object({
  lat: z.coerce.number().finite().min(-90).max(90),
  lon: z.coerce.number().finite().min(-180).max(180),
  mcc: z.coerce.number().optional(),
  mnc: z.coerce.number().optional(),
  lac: z.coerce.number().optional(),
  cellid: z.coerce.number().optional(),
  radio: z.string().optional(),
  range: z.coerce.number().optional(),
  samples: z.coerce.number().optional(),
});

const openCellIdSuccessSchema = z.object({
  cells: z.array(openCellIdCellSchema),
});

const openCellIdErrorSchema = z.object({
  error: z.string().optional(),
  code: z.coerce.number().optional(),
});

export interface OpenCellIdClientOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Maximum bbox span per API call (0.015° ≈ 1.67 km × 1.67 km <= 2.8 km², strictly under OpenCelliD's 4 km² limit). */
  maxTileDegrees?: number;
  /** Safety cap on HTTP requests per corridor call to protect daily OpenCelliD quota. */
  maxTiles?: number;
}

// Fixed official HTTPS endpoint (never accept arbitrary URLs from user input).
const OPENCELLID_BASE_URL = 'https://opencellid.org/cell/getInArea';

function tileBoundingBox(bbox: BoundingBox, maxTileDegrees: number): BoundingBox[] {
  const tiles: BoundingBox[] = [];
  const step = Math.max(0.005, Math.min(0.1, maxTileDegrees));

  for (let lat = bbox.minLat; lat < bbox.maxLat; lat += step) {
    const nextLat = Math.min(bbox.maxLat, lat + step);
    for (let lng = bbox.minLng; lng < bbox.maxLng; lng += step) {
      const nextLng = Math.min(bbox.maxLng, lng + step);
      tiles.push({
        minLat: lat,
        minLng: lng,
        maxLat: nextLat,
        maxLng: nextLng,
      });
    }
  }

  return tiles.length > 0 ? tiles : [bbox];
}

export function createOpenCellIdProvider(options: OpenCellIdClientOptions): CellTowerProvider {
  const apiKey = options.apiKey.trim();
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxTileDegrees = options.maxTileDegrees ?? 0.015;
  const maxTiles = options.maxTiles ?? 25;

  if (!apiKey) {
    throw new Error(
      'OPENCELLID_API_KEY is required to query OpenCelliD. Set it in your environment or use --sample for offline testing.',
    );
  }

  async function querySingleTile(tile: BoundingBox): Promise<CellTower[]> {
    const params = new URLSearchParams({
      key: apiKey,
      BBOX: `${tile.minLat.toFixed(6)},${tile.minLng.toFixed(6)},${tile.maxLat.toFixed(6)},${tile.maxLng.toFixed(6)}`,
      format: 'json',
      limit: '50',
    });

    const response = await fetchImpl(`${OPENCELLID_BASE_URL}?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status === 404) {
      return [];
    }
    if (!response.ok) {
      // Safely parse OpenCelliD's structured error reason without ever echoing the URL or API key.
      let detail = '';
      try {
        const errBody: unknown = await response.json();
        const parsedErr = openCellIdErrorSchema.safeParse(errBody);
        if (parsedErr.success && parsedErr.data.error) {
          detail = ` (${parsedErr.data.error.replaceAll(apiKey, '[REDACTED]')})`;
        }
      } catch {
        // Ignore non-JSON error bodies.
      }
      throw new Error(`OpenCelliD request failed with HTTP status ${response.status}${detail}.`);
    }

    const raw: unknown = await response.json();
    const okParsed = openCellIdSuccessSchema.safeParse(raw);
    if (okParsed.success) {
      return okParsed.data.cells.map((cell, index) => ({
        id:
          cell.cellid !== undefined
            ? `${cell.mcc ?? 'x'}:${cell.mnc ?? 'x'}:${cell.lac ?? 'x'}:${cell.cellid}`
            : `${cell.lat.toFixed(5)}:${cell.lon.toFixed(5)}:${index}`,
        lat: cell.lat,
        lng: cell.lon,
        radio: cell.radio,
        rangeMeters: cell.range,
        samples: cell.samples,
      }));
    }

    const errParsed = openCellIdErrorSchema.safeParse(raw);
    if (errParsed.success && errParsed.data.code === 1) {
      // OpenCelliD code 1 = no cells found in area.
      return [];
    }

    const reason = errParsed.success ? errParsed.data.error ?? 'Unexpected response format' : 'Invalid JSON shape';
    throw new Error(`OpenCelliD response validation failed: ${reason}`);
  }

  return {
    async fetchTowersInBbox(bbox: BoundingBox): Promise<CellTower[]> {
      const tiles = tileBoundingBox(bbox, maxTileDegrees);
      if (tiles.length > maxTiles) {
        throw new Error(
          `Bounding box requires ${tiles.length} OpenCelliD tiles (max ${maxTiles}). Use a smaller searchRadiusMeters or fewer waypoints per request.`,
        );
      }
      const deduped = new Map<string, CellTower>();

      for (const tile of tiles) {
        const towers = await querySingleTile(tile);
        for (const tower of towers) {
          deduped.set(tower.id, tower);
        }
      }

      return Array.from(deduped.values());
    },
  };
}

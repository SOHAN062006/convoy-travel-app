import type {
  DeadZoneRepository,
  SegmentValidationUpdate,
} from '../../db/queries/deadzone.ts';
import type { Logger } from '../logger.ts';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface ValidationJobOptions {
  confirmationThreshold: number;
  rollingWindowDays: number;
  demotionWindowDays: number;
  now?: Date;
}

export interface ValidationJobSummary {
  evaluatedAt: string;
  confirmationThreshold: number;
  rollingWindowDays: number;
  demotionWindowDays: number;
  segmentsWithRecentActivity: number;
  promotedCount: number;
  demotedCount: number;
  retainedConfirmedCount: number;
  eventsMarkedValidated: number;
}

/**
 * Evaluates raw candidate dropout events across independent trips:
 * - Counts DISTINCT trip_ids per segment within `rollingWindowDays` (default 90d).
 *   Multiple reports from the same trip only count as 1 confirmation.
 * - Promotes a segment to `isConfirmed: true` once distinctTripCount >= `confirmationThreshold` (default 3).
 * - Demotes a confirmed segment back to `isConfirmed: false` when it has seen no new
 *   candidate dropout event within `demotionWindowDays` (default 180d).
 * - Keeps confirmed segments active between the 90-day and 180-day windows so temporary
 *   lulls don't flap confirmations while stale ones eventually expire.
 */
export async function runDeadZoneValidationJob(
  repo: DeadZoneRepository,
  options: ValidationJobOptions,
): Promise<ValidationJobSummary> {
  const now = options.now ?? new Date();
  const confirmationCutoff = new Date(now.getTime() - options.rollingWindowDays * MS_PER_DAY);
  const demotionCutoff = new Date(now.getTime() - options.demotionWindowDays * MS_PER_DAY);

  const [recentStats, currentlyConfirmed] = await Promise.all([
    repo.getSegmentValidationStats(confirmationCutoff, now),
    repo.getConfirmedSegments(),
  ]);

  const confirmedById = new Map(currentlyConfirmed.map((s) => [s.segmentId, s]));
  const statsById = new Map(recentStats.map((s) => [s.segmentId, s]));

  // Look up true all-time latest dropout timestamps for confirmed segments missing from the 90-day window
  // so we can accurately decide whether to retain (90–180d) or demote (>180d).
  const staleCheckIds = currentlyConfirmed
    .filter((s) => !statsById.has(s.segmentId))
    .map((s) => s.segmentId);
  const latestMap = await repo.getLatestDropoutTimestamps(staleCheckIds);

  const updates: SegmentValidationUpdate[] = [];
  let promotedCount = 0;
  let demotedCount = 0;
  let retainedConfirmedCount = 0;

  for (const stat of recentStats) {
    const existing = confirmedById.get(stat.segmentId);
    const meetsThreshold = stat.distinctTripCount >= options.confirmationThreshold;

    if (meetsThreshold) {
      if (existing) {
        retainedConfirmedCount += 1;
      } else {
        promotedCount += 1;
      }
      updates.push({
        segmentId: stat.segmentId,
        isConfirmed: true,
        distinctTripCount: stat.distinctTripCount,
        confirmedAt: existing?.confirmedAt ?? now,
        demotedAt: null,
        lastDropoutAt: stat.lastDropoutAt,
        validationUpdatedAt: now,
      });
    } else if (existing) {
      // Has recent activity inside 90d (< threshold), which is certainly inside 180d demotion window.
      retainedConfirmedCount += 1;
      updates.push({
        segmentId: stat.segmentId,
        isConfirmed: true,
        distinctTripCount: stat.distinctTripCount,
        confirmedAt: existing.confirmedAt ?? now,
        demotedAt: null,
        lastDropoutAt: stat.lastDropoutAt,
        validationUpdatedAt: now,
      });
    } else {
      updates.push({
        segmentId: stat.segmentId,
        isConfirmed: false,
        distinctTripCount: stat.distinctTripCount,
        confirmedAt: null,
        demotedAt: null,
        lastDropoutAt: stat.lastDropoutAt,
        validationUpdatedAt: now,
      });
    }
  }

  for (const confirmed of currentlyConfirmed) {
    if (statsById.has(confirmed.segmentId)) {
      continue;
    }
    const latestDropout = latestMap.get(confirmed.segmentId) ?? confirmed.lastDropoutAt;
    if (!latestDropout || latestDropout.getTime() < demotionCutoff.getTime()) {
      demotedCount += 1;
      updates.push({
        segmentId: confirmed.segmentId,
        isConfirmed: false,
        distinctTripCount: 0,
        confirmedAt: null,
        demotedAt: now,
        lastDropoutAt: latestDropout ?? null,
        validationUpdatedAt: now,
      });
    } else {
      retainedConfirmedCount += 1;
      updates.push({
        segmentId: confirmed.segmentId,
        isConfirmed: true,
        distinctTripCount: 0,
        confirmedAt: confirmed.confirmedAt ?? now,
        demotedAt: null,
        lastDropoutAt: latestDropout,
        validationUpdatedAt: now,
      });
    }
  }

  const eventsMarkedValidated = await repo.applyValidationUpdates(updates, now);

  return {
    evaluatedAt: now.toISOString(),
    confirmationThreshold: options.confirmationThreshold,
    rollingWindowDays: options.rollingWindowDays,
    demotionWindowDays: options.demotionWindowDays,
    segmentsWithRecentActivity: recentStats.length,
    promotedCount,
    demotedCount,
    retainedConfirmedCount,
    eventsMarkedValidated,
  };
}

export interface ValidationSchedulerHandle {
  stop: () => void;
  triggerNow: () => Promise<ValidationJobSummary | null>;
}

/**
 * Starts a non-blocking periodic scheduler (default nightly every 24h).
 * Includes an overlap guard so a slow run never stacks with the next tick,
 * and skips eager startup execution so idle databases can scale to zero.
 */
export function startValidationScheduler(
  repo: DeadZoneRepository,
  options: {
    intervalMs: number;
    confirmationThreshold: number;
    rollingWindowDays: number;
    demotionWindowDays: number;
    logger: Logger;
  },
): ValidationSchedulerHandle {
  let running = false;

  const triggerNow = async (): Promise<ValidationJobSummary | null> => {
    if (running) {
      options.logger.warn('deadzone_validation_skipped_overlap');
      return null;
    }
    running = true;
    try {
      const summary = await runDeadZoneValidationJob(repo, {
        confirmationThreshold: options.confirmationThreshold,
        rollingWindowDays: options.rollingWindowDays,
        demotionWindowDays: options.demotionWindowDays,
      });
      options.logger.info('deadzone_validation_completed', { ...summary });
      return summary;
    } catch (error) {
      options.logger.error('deadzone_validation_failed', { error });
      return null;
    } finally {
      running = false;
    }
  };

  if (options.intervalMs <= 0) {
    return {
      stop: () => undefined,
      triggerNow,
    };
  }

  const timer = setInterval(() => {
    void triggerNow();
  }, options.intervalMs);
  timer.unref();

  return {
    stop: () => clearInterval(timer),
    triggerNow,
  };
}

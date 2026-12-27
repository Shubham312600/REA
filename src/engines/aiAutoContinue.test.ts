import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AI_AUTO_CONTINUE_INTERVAL_SECONDS,
  DEFAULT_AI_AUTO_CONTINUE_MAX_BATCHES,
  DEFAULT_AI_AUTO_CONTINUE_MAX_MINUTES,
  MAX_AI_AUTO_CONTINUE_BATCHES,
  MAX_AI_AUTO_CONTINUE_INTERVAL_SECONDS,
  MAX_AI_AUTO_CONTINUE_MINUTES,
  clampAutoContinueIntervalSeconds,
  clampAutoContinueMaxBatches,
  clampAutoContinueMaxMinutes,
  decideAutoContinue,
  formatAutoContinueTimeLeft,
} from '../features/ai/reaAutoContinue';

describe('AI Auto-Continue policy', () => {
  it('clamps custom max batch cap safely to [1, 100] with default 5', () => {
    assert.equal(DEFAULT_AI_AUTO_CONTINUE_MAX_BATCHES, 5);
    assert.equal(MAX_AI_AUTO_CONTINUE_BATCHES, 100);
    assert.equal(clampAutoContinueMaxBatches(undefined), 5);
    assert.equal(clampAutoContinueMaxBatches('bad'), 5);
    assert.equal(clampAutoContinueMaxBatches(0), 1);
    assert.equal(clampAutoContinueMaxBatches(-3), 1);
    assert.equal(clampAutoContinueMaxBatches(34.6), 35);
    assert.equal(clampAutoContinueMaxBatches(100), 100);
    assert.equal(clampAutoContinueMaxBatches(999), 100);
  });

  it('clamps custom max duration safely to [0, 240] minutes with default 0 (unlimited)', () => {
    assert.equal(DEFAULT_AI_AUTO_CONTINUE_MAX_MINUTES, 0);
    assert.equal(MAX_AI_AUTO_CONTINUE_MINUTES, 240);
    assert.equal(clampAutoContinueMaxMinutes(undefined), 0);
    assert.equal(clampAutoContinueMaxMinutes('bad'), 0);
    assert.equal(clampAutoContinueMaxMinutes(-5), 0);
    assert.equal(clampAutoContinueMaxMinutes(0), 0);
    assert.equal(clampAutoContinueMaxMinutes(12.4), 12);
    assert.equal(clampAutoContinueMaxMinutes(240), 240);
    assert.equal(clampAutoContinueMaxMinutes(999), 240);
  });

  it('clamps custom interval safely to [1, 120] seconds with default 1', () => {
    assert.equal(DEFAULT_AI_AUTO_CONTINUE_INTERVAL_SECONDS, 1);
    assert.equal(MAX_AI_AUTO_CONTINUE_INTERVAL_SECONDS, 120);
    assert.equal(clampAutoContinueIntervalSeconds(undefined), 1);
    assert.equal(clampAutoContinueIntervalSeconds('bad'), 1);
    assert.equal(clampAutoContinueIntervalSeconds(0), 1);
    assert.equal(clampAutoContinueIntervalSeconds(-10), 1);
    assert.equal(clampAutoContinueIntervalSeconds(7.4), 7);
    assert.equal(clampAutoContinueIntervalSeconds(120), 120);
    assert.equal(clampAutoContinueIntervalSeconds(999), 120);
  });

  it('formats remaining auto-continue duration compactly', () => {
    assert.equal(formatAutoContinueTimeLeft(0), '0s');
    assert.equal(formatAutoContinueTimeLeft(44_100), '45s');
    assert.equal(formatAutoContinueTimeLeft(4 * 60_000 + 12_000), '4m 12s');
    assert.equal(formatAutoContinueTimeLeft(65 * 60_000), '1h 05m');
  });

  it('stays disabled when setting is off or run was aborted', () => {
    assert.deepEqual(
      decideAutoContinue({
        enabled: false,
        pauseReason: 'ROUND_LIMIT',
        autoBatchesUsed: 0,
        maxBatches: 5,
      }),
      { shouldAutoContinue: false, delaySeconds: 0, reason: 'DISABLED' },
    );

    assert.deepEqual(
      decideAutoContinue({
        enabled: true,
        pauseReason: 'ROUND_LIMIT',
        aborted: true,
        autoBatchesUsed: 0,
        maxBatches: 5,
      }),
      { shouldAutoContinue: false, delaySeconds: 0, reason: 'ABORTED' },
    );
  });

  it('always stops on hard errors and when batch cap is reached', () => {
    assert.deepEqual(
      decideAutoContinue({
        enabled: true,
        pauseReason: 'ERROR',
        errorBanner: 'HTTP 500',
        autoBatchesUsed: 0,
        maxBatches: 5,
      }),
      { shouldAutoContinue: false, delaySeconds: 0, reason: 'HARD_ERROR' },
    );

    assert.deepEqual(
      decideAutoContinue({
        enabled: true,
        pauseReason: 'ROUND_LIMIT',
        errorBanner: 'Unexpected error',
        autoBatchesUsed: 0,
        maxBatches: 5,
      }),
      { shouldAutoContinue: false, delaySeconds: 0, reason: 'HARD_ERROR' },
    );

    assert.deepEqual(
      decideAutoContinue({
        enabled: true,
        pauseReason: 'ROUND_LIMIT',
        autoBatchesUsed: 35,
        maxBatches: 35,
      }),
      { shouldAutoContinue: false, delaySeconds: 0, reason: 'CAP_REACHED' },
    );
  });

  it('honors custom intervalSeconds on batch checkpoints and as a floor on rate limits', () => {
    assert.deepEqual(
      decideAutoContinue({
        enabled: true,
        pauseReason: 'ROUND_LIMIT',
        autoBatchesUsed: 2,
        maxBatches: 5,
      }),
      { shouldAutoContinue: true, delaySeconds: 1, reason: 'ENABLED', remainingMs: null },
    );

    assert.deepEqual(
      decideAutoContinue({
        enabled: true,
        pauseReason: 'ROUND_LIMIT',
        autoBatchesUsed: 2,
        maxBatches: 5,
        intervalSeconds: 8,
      }),
      { shouldAutoContinue: true, delaySeconds: 8, reason: 'ENABLED', remainingMs: null },
    );

    // Rate limit respects whichever is longer: server retryAfterSeconds or user intervalSeconds
    assert.deepEqual(
      decideAutoContinue({
        enabled: true,
        pauseReason: 'RATE_LIMITED',
        errorBanner: '429 rate limited',
        retryAfterSeconds: 28,
        autoBatchesUsed: 0,
        maxBatches: 5,
        intervalSeconds: 10,
      }),
      { shouldAutoContinue: true, delaySeconds: 28, reason: 'ENABLED', remainingMs: null },
    );

    assert.deepEqual(
      decideAutoContinue({
        enabled: true,
        pauseReason: 'RATE_LIMITED',
        errorBanner: '429 rate limited',
        retryAfterSeconds: 12,
        autoBatchesUsed: 0,
        maxBatches: 5,
        intervalSeconds: 45,
      }),
      { shouldAutoContinue: true, delaySeconds: 45, reason: 'ENABLED', remainingMs: null },
    );

    // Defaults to 30s if retryAfterSeconds missing, clamps low to 5s and high to 120s
    assert.equal(
      decideAutoContinue({
        enabled: true,
        pauseReason: 'RATE_LIMITED',
        autoBatchesUsed: 0,
        maxBatches: 5,
      }).delaySeconds,
      30,
    );
    assert.equal(
      decideAutoContinue({
        enabled: true,
        pauseReason: 'RATE_LIMITED',
        retryAfterSeconds: 1,
        autoBatchesUsed: 0,
        maxBatches: 5,
      }).delaySeconds,
      5,
    );
    assert.equal(
      decideAutoContinue({
        enabled: true,
        pauseReason: 'RATE_LIMITED',
        retryAfterSeconds: 500,
        autoBatchesUsed: 0,
        maxBatches: 5,
      }).delaySeconds,
      120,
    );
  });

  it('enforces custom maxMinutes duration budget and stops before exceeding it', () => {
    const start = 1_000_000;
    const allowed = decideAutoContinue({
      enabled: true,
      pauseReason: 'ROUND_LIMIT',
      autoBatchesUsed: 1,
      maxBatches: 50,
      maxMinutes: 10,
      intervalSeconds: 5,
      autoStartedAtEpochMs: start,
      nowEpochMs: start + 4 * 60_000,
    });
    assert.deepEqual(allowed, {
      shouldAutoContinue: true,
      delaySeconds: 5,
      reason: 'ENABLED',
      remainingMs: 6 * 60_000,
    });

    const expired = decideAutoContinue({
      enabled: true,
      pauseReason: 'ROUND_LIMIT',
      autoBatchesUsed: 1,
      maxBatches: 50,
      maxMinutes: 10,
      autoStartedAtEpochMs: start,
      nowEpochMs: start + 10 * 60_000,
    });
    assert.deepEqual(expired, {
      shouldAutoContinue: false,
      delaySeconds: 0,
      reason: 'TIME_LIMIT_REACHED',
      remainingMs: 0,
    });

    const delayOverrun = decideAutoContinue({
      enabled: true,
      pauseReason: 'ROUND_LIMIT',
      autoBatchesUsed: 1,
      maxBatches: 50,
      maxMinutes: 10,
      intervalSeconds: 30,
      autoStartedAtEpochMs: start,
      nowEpochMs: start + 10 * 60_000 - 15_000,
    });
    assert.deepEqual(delayOverrun, {
      shouldAutoContinue: false,
      delaySeconds: 0,
      reason: 'TIME_LIMIT_REACHED',
      remainingMs: 15_000,
    });
  });
});

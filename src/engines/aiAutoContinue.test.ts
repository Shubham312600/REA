import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AI_AUTO_CONTINUE_MAX_BATCHES,
  clampAutoContinueMaxBatches,
  decideAutoContinue,
} from '../features/ai/reaAutoContinue';

describe('AI Auto-Continue policy', () => {
  it('clamps max batch cap safely to [1, 25] with default 5', () => {
    assert.equal(DEFAULT_AI_AUTO_CONTINUE_MAX_BATCHES, 5);
    assert.equal(clampAutoContinueMaxBatches(undefined), 5);
    assert.equal(clampAutoContinueMaxBatches('bad'), 5);
    assert.equal(clampAutoContinueMaxBatches(0), 1);
    assert.equal(clampAutoContinueMaxBatches(-3), 1);
    assert.equal(clampAutoContinueMaxBatches(10.6), 11);
    assert.equal(clampAutoContinueMaxBatches(999), 25);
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
        autoBatchesUsed: 5,
        maxBatches: 5,
      }),
      { shouldAutoContinue: false, delaySeconds: 0, reason: 'CAP_REACHED' },
    );
  });

  it('auto-continues batch checkpoints quickly and respects bounded rate-limit cooldowns', () => {
    assert.deepEqual(
      decideAutoContinue({
        enabled: true,
        pauseReason: 'ROUND_LIMIT',
        autoBatchesUsed: 2,
        maxBatches: 5,
      }),
      { shouldAutoContinue: true, delaySeconds: 1, reason: 'ENABLED' },
    );

    assert.deepEqual(
      decideAutoContinue({
        enabled: true,
        pauseReason: 'RATE_LIMITED',
        errorBanner: '429 rate limited',
        retryAfterSeconds: 28,
        autoBatchesUsed: 0,
        maxBatches: 5,
      }),
      { shouldAutoContinue: true, delaySeconds: 28, reason: 'ENABLED' },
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
});

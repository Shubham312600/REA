import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_NEAR_BOTTOM_THRESHOLD_PX,
  decideChatAutoScroll,
  getDistanceFromBottom,
  isNearBottom,
} from '../features/ai/chatScrollPolicy.ts';

describe('chatScrollPolicy', () => {
  it('computes distance from bottom and handles non-overflowing containers', () => {
    assert.equal(
      getDistanceFromBottom({ scrollTop: 0, clientHeight: 600, scrollHeight: 400 }),
      0,
    );
    assert.equal(
      getDistanceFromBottom({ scrollTop: 300, clientHeight: 500, scrollHeight: 1200 }),
      400,
    );
    assert.equal(
      isNearBottom({ scrollTop: 0, clientHeight: 600, scrollHeight: 0 }),
      true,
    );
    assert.equal(
      isNearBottom({ scrollTop: 0, clientHeight: 600, scrollHeight: 500 }),
      true,
    );
  });

  it('respects near-bottom threshold boundaries', () => {
    const atBoundary = {
      scrollTop: 1000 - 500 - DEFAULT_NEAR_BOTTOM_THRESHOLD_PX,
      clientHeight: 500,
      scrollHeight: 1000,
    };
    const beyondBoundary = {
      scrollTop: 1000 - 500 - (DEFAULT_NEAR_BOTTOM_THRESHOLD_PX + 1),
      clientHeight: 500,
      scrollHeight: 1000,
    };
    assert.equal(isNearBottom(atBoundary), true);
    assert.equal(isNearBottom(beyondBoundary), false);
    assert.equal(isNearBottom(beyondBoundary, 200), true);
  });

  it('suppresses auto-scroll on assistant updates when user scrolled up', () => {
    const decision = decideChatAutoScroll({
      userScrolledUp: true,
      isNearBottom: false,
      reason: 'assistant_update',
    });
    assert.deepEqual(decision, {
      shouldScroll: false,
      behavior: 'auto',
      showJumpButton: true,
      nextShouldFollow: false,
    });
  });

  it('suppresses auto-scroll on approval prompts when user is not near bottom', () => {
    const decision = decideChatAutoScroll({
      userScrolledUp: false,
      isNearBottom: false,
      reason: 'approval_prompt',
    });
    assert.deepEqual(decision, {
      shouldScroll: false,
      behavior: 'auto',
      showJumpButton: true,
      nextShouldFollow: false,
    });
  });

  it('uses non-queued instant follow when user is actively at bottom', () => {
    const decision = decideChatAutoScroll({
      userScrolledUp: false,
      isNearBottom: true,
      reason: 'assistant_update',
    });
    assert.deepEqual(decision, {
      shouldScroll: true,
      behavior: 'auto',
      showJumpButton: false,
      nextShouldFollow: true,
    });
  });

  it('re-engages follow on session switch, user send, and manual jump', () => {
    assert.deepEqual(
      decideChatAutoScroll({
        userScrolledUp: true,
        isNearBottom: false,
        reason: 'session_switch',
      }),
      {
        shouldScroll: true,
        behavior: 'auto',
        showJumpButton: false,
        nextShouldFollow: true,
      },
    );

    assert.deepEqual(
      decideChatAutoScroll({
        userScrolledUp: true,
        isNearBottom: false,
        reason: 'user_sent',
      }),
      {
        shouldScroll: true,
        behavior: 'smooth',
        showJumpButton: false,
        nextShouldFollow: true,
      },
    );

    assert.deepEqual(
      decideChatAutoScroll({
        userScrolledUp: true,
        isNearBottom: false,
        reason: 'manual_jump',
      }),
      {
        shouldScroll: true,
        behavior: 'smooth',
        showJumpButton: false,
        nextShouldFollow: true,
      },
    );
  });

  it('handles NaN or Infinity scroll metrics safely', () => {
    assert.equal(
      getDistanceFromBottom({ scrollTop: Number.NaN, clientHeight: 500, scrollHeight: 1000 }),
      500,
    );
    assert.equal(
      isNearBottom({ scrollTop: Number.POSITIVE_INFINITY, clientHeight: 500, scrollHeight: 1000 }, -10),
      false,
    );
  });
});

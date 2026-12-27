export interface ScrollMetrics {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}

export type ChatScrollReason =
  | 'user_sent'
  | 'session_switch'
  | 'assistant_update'
  | 'approval_prompt'
  | 'manual_jump';

export interface ChatScrollDecisionInput {
  userScrolledUp: boolean;
  isNearBottom: boolean;
  reason: ChatScrollReason;
}

export interface ChatScrollDecision {
  shouldScroll: boolean;
  behavior: 'auto' | 'smooth';
  showJumpButton: boolean;
  nextShouldFollow: boolean;
}

export const DEFAULT_NEAR_BOTTOM_THRESHOLD_PX = 120;

export function getDistanceFromBottom(metrics: ScrollMetrics): number {
  const scrollHeight = Number.isFinite(metrics.scrollHeight) ? metrics.scrollHeight : 0;
  const scrollTop = Number.isFinite(metrics.scrollTop) ? metrics.scrollTop : 0;
  const clientHeight = Number.isFinite(metrics.clientHeight) ? metrics.clientHeight : 0;
  return Math.max(0, scrollHeight - (scrollTop + clientHeight));
}

export function isNearBottom(
  metrics: ScrollMetrics,
  thresholdPx: number = DEFAULT_NEAR_BOTTOM_THRESHOLD_PX,
): boolean {
  if (metrics.scrollHeight <= metrics.clientHeight) {
    return true;
  }
  const threshold = Number.isFinite(thresholdPx) && thresholdPx >= 0 ? thresholdPx : DEFAULT_NEAR_BOTTOM_THRESHOLD_PX;
  return getDistanceFromBottom(metrics) <= threshold;
}

export function decideChatAutoScroll(input: ChatScrollDecisionInput): ChatScrollDecision {
  const { userScrolledUp, isNearBottom: nearBottom, reason } = input;

  if (reason === 'session_switch') {
    return {
      shouldScroll: true,
      behavior: 'auto',
      showJumpButton: false,
      nextShouldFollow: true,
    };
  }

  if (reason === 'user_sent' || reason === 'manual_jump') {
    return {
      shouldScroll: true,
      behavior: 'smooth',
      showJumpButton: false,
      nextShouldFollow: true,
    };
  }

  // For assistant updates or approval prompts, never yank the user if they scrolled away
  if (userScrolledUp || !nearBottom) {
    return {
      shouldScroll: false,
      behavior: 'auto',
      showJumpButton: true,
      nextShouldFollow: false,
    };
  }

  return {
    shouldScroll: true,
    behavior: 'auto',
    showJumpButton: false,
    nextShouldFollow: true,
  };
}

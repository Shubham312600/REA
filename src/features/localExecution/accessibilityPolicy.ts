/**
 * Pure TypeScript accessibility scoping and hierarchy-redaction policy aligned with
 * native/android/services/ReaAccessibilityService.kt.
 *
 * Security invariants:
 * - Never targets or clicks OS installer, permission, MediaProjection, SystemUI, Settings, or Shizuku dialogs.
 * - Enforces strict target-package equality and bounded hierarchy depth/node counts.
 * - Masks password, OTP, PIN, passcode, and payment fields completely before display or export.
 */

import { isValidAndroidPackageName, type ExecutionEvidenceType } from './executionContracts';
import { redactAccessibilityNodeText } from './executionRedaction';
import type { LocalExecutionReasonCode } from './executionErrorModel';

export const MAX_HIERARCHY_NODES = 80;
export const MAX_HIERARCHY_DEPTH = 8;

export const BLOCKED_CONSENT_PACKAGES: ReadonlySet<string> = new Set([
  'com.android.packageinstaller',
  'com.google.android.packageinstaller',
  'com.android.permissioncontroller',
  'com.google.android.permissioncontroller',
  'com.android.systemui',
  'com.android.settings',
  'moe.shizuku.privileged.api',
]);

export const ALLOWED_ACCESSIBILITY_ACTIONS = [
  'CLICK_NODE',
  'SCROLL_FORWARD',
  'SCROLL_BACKWARD',
  'GLOBAL_BACK',
  'GLOBAL_HOME',
] as const;

export type AllowedAccessibilityAction = (typeof ALLOWED_ACCESSIBILITY_ACTIONS)[number];

const ACTION_SET = new Set<string>(ALLOWED_ACCESSIBILITY_ACTIONS);

export function isPackageAllowedForAccessibility(
  candidatePackage: string | null | undefined,
  activeTargetPackage: string | null | undefined,
): boolean {
  if (!candidatePackage || !activeTargetPackage) return false;
  const candidate = candidatePackage.trim();
  const target = activeTargetPackage.trim();
  if (!isValidAndroidPackageName(target)) return false;
  if (BLOCKED_CONSENT_PACKAGES.has(candidate.toLowerCase())) return false;
  return candidate === target;
}

export function canPerformAccessibilityAction(
  actionType: string,
  candidatePackage: string | null | undefined,
  activeTargetPackage: string | null | undefined,
): { allowed: boolean; reasonCode: LocalExecutionReasonCode; safeMessage: string } {
  if (!ACTION_SET.has(actionType)) {
    return {
      allowed: false,
      reasonCode: 'UNKNOWN_OPERATION_ID',
      safeMessage: 'Action is not in the allowlisted local UI action set.',
    };
  }
  if (!isPackageAllowedForAccessibility(candidatePackage, activeTargetPackage)) {
    return {
      allowed: false,
      reasonCode: 'CONSENT_REQUIRED',
      safeMessage: 'Refused UI action outside the bound target package or on a protected system dialog.',
    };
  }
  return {
    allowed: true,
    reasonCode: 'OK',
    safeMessage: 'Scoped accessibility action permitted for bound target package.',
  };
}

export interface RawAccessibilityNode {
  depth: number;
  className?: string | null;
  viewId?: string | null;
  text?: string | null;
  contentDescription?: string | null;
  hint?: string | null;
  isPassword?: boolean;
  clickable?: boolean;
  scrollable?: boolean;
}

export interface SanitizedAccessibilityNode {
  index: number;
  depth: number;
  className: string | null;
  viewId: string | null;
  text: string | null;
  contentDescription: string | null;
  clickable: boolean;
  scrollable: boolean;
  sensitiveFieldBlocked: boolean;
  redacted: boolean;
}

export interface SanitizedHierarchySummary {
  ok: boolean;
  targetPackage: string;
  nodes: SanitizedAccessibilityNode[];
  nodeCount: number;
  sensitiveNodesBlocked: number;
  truncated: boolean;
  evidenceType: ExecutionEvidenceType;
}

export function sanitizeAccessibilityHierarchy(
  targetPackage: string,
  rawNodes: ReadonlyArray<RawAccessibilityNode>,
  options: { maxNodes?: number; maxDepth?: number } = {},
): SanitizedHierarchySummary {
  const maxNodes = Math.max(1, Math.min(MAX_HIERARCHY_NODES, Math.floor(options.maxNodes ?? MAX_HIERARCHY_NODES)));
  const maxDepth = Math.max(1, Math.min(MAX_HIERARCHY_DEPTH, Math.floor(options.maxDepth ?? MAX_HIERARCHY_DEPTH)));

  const nodes: SanitizedAccessibilityNode[] = [];
  let sensitiveNodesBlocked = 0;
  let truncated = false;

  for (const raw of rawNodes) {
    if (nodes.length >= maxNodes) {
      truncated = true;
      break;
    }
    if (raw.depth > maxDepth) {
      truncated = true;
      continue;
    }
    const redacted = redactAccessibilityNodeText({
      text: raw.text,
      contentDescription: raw.contentDescription,
      hint: raw.hint ?? raw.viewId,
      isPassword: raw.isPassword,
    });
    if (redacted.sensitiveFieldBlocked) sensitiveNodesBlocked += 1;
    nodes.push({
      index: nodes.length,
      depth: raw.depth,
      className: raw.className ? raw.className.slice(0, 120) : null,
      viewId: raw.viewId ? raw.viewId.slice(0, 120) : null,
      text: redacted.text,
      contentDescription: redacted.contentDescription,
      clickable: Boolean(raw.clickable),
      scrollable: Boolean(raw.scrollable),
      sensitiveFieldBlocked: redacted.sensitiveFieldBlocked,
      redacted: redacted.redacted,
    });
  }

  return {
    ok: true,
    targetPackage,
    nodes,
    nodeCount: nodes.length,
    sensitiveNodesBlocked,
    truncated,
    evidenceType: 'OBSERVED_TARGET_APP',
  };
}

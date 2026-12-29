import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

describe('UI Transformation Batch 1 — Design Tokens, Motion Engine & Core Primitives', () => {
  it('defines GPU-composited motion keyframes, tactile button sheen, and reduced-motion guards in src/index.css', () => {
    const css = fs.readFileSync('src/index.css', 'utf8');
    assert.match(css, /@import "tailwindcss";/);
    assert.match(css, /--ease-spring:/);
    assert.match(css, /--ease-bounce:/);
    assert.match(css, /@keyframes reaFadeSlideUp/);
    assert.match(css, /@keyframes reaPopIn/);
    assert.match(css, /@keyframes reaSheetUp/);
    assert.match(css, /@keyframes reaCaretBlink/);
    assert.match(css, /\.rea-btn-primary::after/);
    assert.match(css, /\.rea-stagger/);
    assert.match(css, /\.rea-pulse-dot/);
    assert.match(css, /\.rea-shimmer/);
    assert.match(css, /prefers-reduced-motion:\s*reduce/);
    assert.match(css, /--shadow-card:/);
    assert.match(css, /--shadow-elevated:/);
    assert.match(css, /--shadow-overlay:/);
  });

  it('provides reusable accessible UI primitives in src/ui/primitives.tsx', () => {
    const src = fs.readFileSync('src/ui/primitives.tsx', 'utf8');
    assert.match(src, /export function Button\(/);
    assert.match(src, /export function IconButton\(/);
    assert.match(src, /export function Surface\(/);
    assert.match(src, /export function BottomSheet\(/);
    assert.match(src, /export function ProgressStepper\(/);
    assert.match(src, /export function SegmentedControl</);
    assert.match(src, /export function SkeletonLine\(/);
    assert.match(src, /export function SkeletonCard\(/);
    assert.match(src, /role="dialog"/);
    assert.match(src, /role="tablist"/);
    assert.match(src, /Escape/);
  });

  it('upgrades WorkstationUI components with motion classes while preserving all existing exports', () => {
    const src = fs.readFileSync('src/components/WorkstationUI.tsx', 'utf8');
    for (const sym of [
      'export function StatusChip',
      'export function SectionHeader',
      'export function EmptyState',
      'export function LoadingIndicator',
      'export function ErrorBanner',
      'export function FeatureUnavailableNotice',
      'export function WorkspacePanel',
      'export function SearchBar',
      'export function SubScreenTopBar',
      'export function ConfirmDialog',
      'export function FilterChip',
      'export function ProjectCard',
    ]) {
      assert.ok(src.includes(sym), `Missing export ${sym}`);
    }
    assert.match(src, /rea-btn/);
    assert.match(src, /rea-press/);
    assert.match(src, /rea-card-hover/);
    assert.match(src, /rea-pop/);
    assert.match(src, /rea-pulse-dot/);
  });
});

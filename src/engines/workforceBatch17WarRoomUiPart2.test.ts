import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

const read = (p: string) => fs.readFileSync(p, 'utf8');

describe('Workforce Batch 5 — Unified AI War Room UI Part 2 & Live SSE Integration', () => {
  const part1 = read('src/components/ai/WarRoomPanelsPart1.tsx');
  const part2 = read('src/components/ai/WarRoomPanelsPart2.tsx');

  it('mounts all 10 unified War Room panel tabs and connects live SSE stream in Part 1', () => {
    for (const tabId of [
      'activity',
      'conversations',
      'workforce',
      'tasks',
      'alerts',
      'metrics',
      'missions',
      'workspaces',
      'repo',
      'knowledge',
    ]) {
      assert.match(part1, new RegExp(`id:\\s*'${tabId}'`), `Missing tab "${tabId}"`);
    }
    assert.match(part1, /streamProjectEvents\(/);
    assert.match(part1, /onHistoryGap:/);
    assert.match(part1, /<WarRoomPanelsPart2/);
  });

  it('implements all 6 Part 2 supervision & control panels with real WarRoomApiClient calls', () => {
    assert.match(part2, /acknowledgeAlert/);
    assert.match(part2, /resolveAlert/);
    assert.match(part2, /upsertAlertRule/);
    assert.match(part2, /getMetrics/);
    assert.match(part2, /exportSnapshot/);
    assert.match(part2, /createMission/);
    assert.match(part2, /missionAction/);
    assert.match(part2, /getWorkspaces/);
    assert.match(part2, /getLeases/);
    assert.match(part2, /reconcileLeases/);
    assert.match(part2, /getTransactions/);
    assert.match(part2, /searchRepository/);
    assert.match(part2, /getRepositoryDrift/);
    assert.match(part2, /getSwarms/);
    assert.match(part2, /getBlackboard/);
    assert.match(part2, /getMemories/);
  });

  it('enforces safe React bindings, flat surfaces, and zero decorative slop in War Room panels', () => {
    for (const [name, src] of [
      ['WarRoomPanelsPart1.tsx', part1],
      ['WarRoomPanelsPart2.tsx', part2],
    ] as const) {
      assert.doesNotMatch(src, /dangerouslySetInnerHTML/, `${name} must not use dangerouslySetInnerHTML`);
      assert.doesNotMatch(src, /\.innerHTML\s*=/, `${name} must not assign innerHTML`);
      assert.doesNotMatch(src, /animate-pulse/, `${name} must avoid decorative pulsing dots`);
      assert.doesNotMatch(src, /border-l-[24]/, `${name} must avoid thick left accent borders`);
    }
  });
});

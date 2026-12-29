import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

describe('UI Batch 4 — Project Detail, Workspace & History', () => {
  it('upgrades ProjectDetailScreen with desktop grid balance and motion while keeping worker extraction intact', () => {
    const src = readFileSync('src/screens/ProjectDetailScreen.tsx', 'utf8');
    assert.match(src, /runArtifactExtractionWithWorker/);
    assert.match(src, /verifyStoredProjectIntegrity/);
    assert.match(src, /lg:grid-cols-4/);
    assert.match(src, /rea-btn-primary/);
    assert.match(src, /rea-stagger/);
    assert.match(src, /rea-card-hover/);
  });

  it('upgrades WorkspaceScreen with SegmentedControl tabs and motion transitions', () => {
    const src = readFileSync('src/screens/WorkspaceScreen.tsx', 'utf8');
    assert.match(src, /SegmentedControl/);
    assert.match(src, /rea-surface-card/);
    assert.match(src, /rea-enter/);
    assert.match(src, /rea-stagger/);
    assert.match(src, /derivePreviewCapabilities/);
  });

  it('upgrades HistoryScreen dialog/cards while preserving all cloud sync contracts', () => {
    const src = readFileSync('src/screens/HistoryScreen.tsx', 'utf8');
    assert.match(src, /syncAllHistoryWithCloud/);
    assert.match(src, /canSyncWithCloud/);
    assert.match(src, /deleteCloudChatSession/);
    assert.match(src, /deleteCloudTeamRun/);
    assert.match(src, /Local storage only/);
    assert.match(src, /role="dialog"/);
    assert.match(src, /aria-modal="true"/);
    assert.match(src, /rea-pop/);
    assert.match(src, /rea-card-hover/);
  });
});

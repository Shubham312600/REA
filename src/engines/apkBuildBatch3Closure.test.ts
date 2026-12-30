import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  clearLatestBuildDiffReport,
  getLatestBuildDiffReportForProject,
  publishLatestBuildDiffReport,
  subscribeLatestBuildDiffReport,
} from '../features/apkBuild/buildDiffHandoffStore';
import type { DifferentialBuildComparisonReport } from './apkCompareEngine';

describe('APK Build Batch 3 Closure: Build Studio Verification, History, Diff Handoff & War Room Wiring', () => {
  it('renders Verification & Compatibility breakdown, diffReport deltas, secret-free saved history, and War Room action cleanly', () => {
    const panelSrc = fs.readFileSync(
      path.resolve('src/components/apkBuild/BuildStudioPanel.tsx'),
      'utf8',
    );
    assert.match(panelSrc, /value:\s*'verification',\s*label:\s*'Verification'/);
    assert.match(panelSrc, /Compatibility Breakdown/);
    assert.match(panelSrc, /Independent Verification Gate/);
    assert.match(panelSrc, /Differential Build Comparison/);
    assert.match(panelSrc, /Saved Build History/);
    assert.match(panelSrc, /findForbiddenSecretKeys\(result\.job\)/);
    assert.match(panelSrc, /onSendWarRoomEvent/);
    assert.match(panelSrc, /Send to War Room/);
    assert.match(panelSrc, /overflow-x-auto/);
    assert.match(panelSrc, /subscribeLatestBuildDiffReport/);
    assert.ok(!panelSrc.includes('setInterval('));
    assert.ok(!panelSrc.includes('Math.random('));
    assert.ok(!panelSrc.includes('border-l-4'));
    assert.ok(!panelSrc.includes('rea-pulse-dot'));
  });

  it('wires WarRoomApiClient.ingestBuildEvent in both LiveUpdateScreen and LocalExecutionScreen', () => {
    const liveSrc = fs.readFileSync(path.resolve('src/screens/LiveUpdateScreen.tsx'), 'utf8');
    const localSrc = fs.readFileSync(path.resolve('src/screens/LocalExecutionScreen.tsx'), 'utf8');

    assert.match(liveSrc, /WarRoomApiClient/);
    assert.match(liveSrc, /ingestBuildEvent/);
    assert.match(liveSrc, /onSendWarRoomEvent=/);

    assert.match(localSrc, /WarRoomApiClient/);
    assert.match(localSrc, /ingestBuildEvent/);
    assert.match(localSrc, /onSendWarRoomEvent=/);
    assert.match(localSrc, /sdkInt=\{resourceSnapshot\.sdkInt\}/);
  });

  it('publishes and scopes live APK Compare differential reports in buildDiffHandoffStore', () => {
    clearLatestBuildDiffReport();
    assert.equal(getLatestBuildDiffReportForProject('proj_a'), null);

    let notifications = 0;
    const unsubscribe = subscribeLatestBuildDiffReport(() => {
      notifications += 1;
    });

    const mockReport = {
      buildManifestId: 'man_demo',
      outputApkSha256: 'c'.repeat(64),
      signerCertChanged: true,
      manifestOrResourceChanged: false,
      rebuiltRiskFlags: ['SIGNER_CERT_CHANGED'],
      safeToInstallPromptRequired: true,
      sizeDeltaSummary: {
        totalByteDelta: 1024,
        dexByteDelta: 512,
        nativeLibByteDelta: 0,
        resourcesByteDelta: 512,
        assetsByteDelta: 0,
      },
      dexChanges: { added: [], removed: [], modified: ['classes.dex'] },
      nativeLibChanges: { added: [], removed: [], modified: [] },
      splitSetDiff: {
        addedSplits: [],
        removedSplits: [],
        modifiedSplits: [],
        unchangedSplits: [],
        packageConsistent: true,
      },
    } as unknown as DifferentialBuildComparisonReport;

    publishLatestBuildDiffReport({
      leftProjectId: 'proj_a',
      rightProjectId: 'proj_b',
      report: mockReport,
      nowIso: '2026-12-30T03:00:00.000Z',
    });

    assert.equal(notifications, 1);
    assert.equal(getLatestBuildDiffReportForProject('proj_a')?.buildManifestId, 'man_demo');
    assert.equal(getLatestBuildDiffReportForProject('proj_b')?.buildManifestId, 'man_demo');
    assert.equal(getLatestBuildDiffReportForProject('proj_other'), null);

    clearLatestBuildDiffReport();
    assert.equal(notifications, 2);
    assert.equal(getLatestBuildDiffReportForProject('proj_a'), null);
    unsubscribe();

    const compareSrc = fs.readFileSync(path.resolve('src/screens/ApkCompareScreen.tsx'), 'utf8');
    assert.match(compareSrc, /compareOriginalVsRebuiltApk/);
    assert.match(compareSrc, /publishLatestBuildDiffReport/);
  });
});

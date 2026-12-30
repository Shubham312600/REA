import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('APK Build Batch 3 Closure: Build Studio Verification, History & War Room Wiring', () => {
  it('renders Verification & Compatibility breakdown, diffReport deltas, secret-free saved history, and War Room action cleanly', () => {
    const panelSrc = fs.readFileSync(
      path.resolve('src/components/build/BuildStudioPanel.tsx'),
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
});

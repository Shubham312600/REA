import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_SIMULATION_EVENTS,
  createInitialSimulationState,
  resetPreviewSimulationState,
  simulateSeekAction,
  simulateSpinnerSelectAction,
  simulateTabSelectAction,
  simulateTapAction,
  simulateTextInputAction,
  simulateToggleAction,
} from '../features/preview/previewSimulator';
import type { PreviewIrNode } from '../core/models';

function makeNode(overrides: Partial<PreviewIrNode>): PreviewIrNode {
  return {
    id: 'node_1',
    tag: 'Button',
    displayLabel: 'Button (btn_submit)',
    attributes: {},
    resolvedProps: {},
    evidence: {},
    isUnsupported: false,
    children: [],
    ...overrides,
  };
}

describe('Batch 4 — Safe Preview Simulation Engine', () => {
  it('never guesses navigation on taps without static evidence and always stamps isSimulated: true', () => {
    let state = createInitialSimulationState();
    const res = simulateTapAction({
      state,
      screenId: 'scr_main',
      node: makeNode({ interactionDescriptor: { kind: 'BUTTON' } }),
      nowMs: 1700000000000,
    });
    assert.equal(res.navigateToTargetId, null);
    assert.match(res.message, /No static navigation evidence found\./);
    assert.equal(res.state.events.length, 1);
    assert.equal(res.state.events[0].isSimulated, true);
    assert.equal(res.state.events[0].action, 'TAP');
    assert.equal(res.state.events[0].evidenceOrigin, 'SYNTHETIC_PLACEHOLDER');

    const navRes = simulateTapAction({
      state: res.state,
      screenId: 'scr_main',
      node: makeNode({ interactionDescriptor: { kind: 'BUTTON', staticDestination: 'homeDest' } }),
      nowMs: 1700000001000,
    });
    assert.equal(navRes.navigateToTargetId, 'homeDest');
    assert.equal(navRes.state.events[0].action, 'NAVIGATE');
    assert.equal(navRes.state.events[0].evidenceOrigin, 'NAVIGATION_GRAPH');
    assert.equal(navRes.state.events[0].isSimulated, true);

    const overrideRes = simulateTapAction({
      state: navRes.state,
      screenId: 'scr_main',
      node: makeNode({ interactionDescriptor: { kind: 'BUTTON' } }),
      overrideDestinationId: 'scr_settings',
    });
    assert.equal(overrideRes.navigateToTargetId, 'scr_settings');
    assert.equal(overrideRes.state.events[0].evidenceOrigin, 'USER_OVERRIDE');
    state = overrideRes.state;
    assert.equal(state.events.length, 3);
  });

  it('tracks local text, toggle, seek, spinner, tab state and resets cleanly', () => {
    let state = createInitialSimulationState();
    state = simulateTextInputAction({ state, screenId: 's1', node: makeNode({ id: 'et_1', tag: 'EditText' }), value: 'hello' });
    state = simulateToggleAction({ state, screenId: 's1', node: makeNode({ id: 'cb_1', tag: 'CheckBox' }), nextChecked: true });
    state = simulateSeekAction({ state, screenId: 's1', node: makeNode({ id: 'sb_1', tag: 'SeekBar' }), value: 75 });
    state = simulateSpinnerSelectAction({ state, screenId: 's1', node: makeNode({ id: 'sp_1', tag: 'Spinner' }), index: 2, optionLabel: 'High' });
    state = simulateTabSelectAction({ state, screenId: 's1', node: makeNode({ id: 'tb_1', tag: 'TabLayout' }), tabIndex: 1 });

    assert.equal(state.textByNode.et_1, 'hello');
    assert.equal(state.checkedByNode.cb_1, true);
    assert.equal(state.seekByNode.sb_1, 75);
    assert.equal(state.selectedIndexByNode.sp_1, 2);
    assert.equal(state.activeTabByNode.tb_1, 1);
    assert.ok(state.events.every((e) => e.isSimulated === true));

    const reset = resetPreviewSimulationState('s1');
    assert.equal(Object.keys(reset.textByNode).length, 0);
    assert.equal(Object.keys(reset.checkedByNode).length, 0);
    assert.equal(reset.events.length, 1);
    assert.equal(reset.events[0].action, 'RESET');
    assert.equal(reset.events[0].isSimulated, true);
  });

  it('bounds the simulated event log to MAX_SIMULATION_EVENTS', () => {
    let state = createInitialSimulationState();
    const btn = makeNode({});
    for (let i = 0; i < MAX_SIMULATION_EVENTS + 15; i++) {
      state = simulateTapAction({ state, screenId: 's1', node: btn }).state;
    }
    assert.equal(state.events.length, MAX_SIMULATION_EVENTS);
  });
});

describe('Batch 4 — Preview Lab & Reconstructed Preview UI Contracts', () => {
  const labSrc = fs.readFileSync(path.resolve('src/screens/PreviewLabScreen.tsx'), 'utf8');
  const reconSrc = fs.readFileSync(path.resolve('src/screens/ReconstructedPreviewScreen.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  const ctxSrc = fs.readFileSync(path.resolve('src/state/AppStateContext.tsx'), 'utf8');
  const detailSrc = fs.readFileSync(path.resolve('src/screens/ProjectDetailScreen.tsx'), 'utf8');

  it('renders exact dual-mode copy and honest readiness gates in PreviewLabScreen', () => {
    assert.match(labSrc, /Explore screens built from decoded APK resources\. Some controls and navigation are simulated\./);
    assert.match(labSrc, /Install and launch the original APK using Android\. Requires native Android support and user approval\./);
    assert.match(labSrc, /Analysis Readiness/);
    assert.match(labSrc, /Strict mode separation/);
  });

  it('keeps mode boundary, profile controls, mobile drawers, and XSS hygiene in ReconstructedPreviewScreen', () => {
    assert.match(reconSrc, /describePreviewModeBoundary\('RECONSTRUCTED'\)/);
    assert.match(reconSrc, /compileLayoutToIrCached/);
    assert.match(reconSrc, /Reset State/);
    assert.match(reconSrc, /Runtime rendering unavailable in reconstructed mode\./);
    assert.match(reconSrc, /isSimulated: true/);
    assert.match(reconSrc, /mobileScreensOpen/);
    assert.match(reconSrc, /mobileInspectorOpen/);
    assert.equal(/dangerouslySetInnerHTML|eval\(|new Function/.test(reconSrc), false);
  });

  it('wires the preview_lab route in AppStateContext, App, and ProjectDetailScreen', () => {
    assert.match(ctxSrc, /name: 'preview_lab'/);
    assert.match(appSrc, /case 'preview_lab':/);
    assert.match(detailSrc, /name: 'preview_lab'/);
    assert.match(detailSrc, /Preview Lab/);
  });
});

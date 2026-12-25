import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DiscoveredPreviewScreen } from '../core/models';
import {
  WIDGET_RENDERER_REGISTRY,
  buildLayoutDiagnostic,
  evaluateConstraintLayoutDiagnostics,
  resolveWidgetCapability,
} from '../features/preview/rendererRegistry';
import { parseXmlDocumentSafe } from '../features/preview/xmlLiteParser';
import { compileLayoutToIr, DEFAULT_DEVICE_PROFILE } from './previewEngine';

const TEST_SCREEN: DiscoveredPreviewScreen = {
  id: 'scr_b4',
  title: 'MainActivity',
  subtitle: 'res/layout/activity_main.xml',
  layoutPath: 'res/layout/activity_main.xml',
  activityName: 'com.example.MainActivity',
  isLauncher: true,
  sourceKind: 'MANIFEST_LINKED',
  confidence: 'HIGH',
  evidenceSource: 'DECODED_XML_LAYOUT',
  qualifierLabel: 'default',
  kind: 'ACTIVITY',
};

describe('Batch 4: Capability-Based Renderer Registry & Partial IR Hardening', () => {
  it('declares capability metadata for all required widget, container, list, Material, and custom-view families', () => {
    const requiredTags = [
      ['TextView', 'text', false],
      ['ImageView', 'image', false],
      ['Button', 'button', false],
      ['EditText', 'input', false],
      ['CheckBox', 'toggle', false],
      ['LinearLayout', 'linear', false],
      ['FrameLayout', 'frame', false],
      ['RelativeLayout', 'relative', false],
      ['ScrollView', 'scroll', false],
      ['HorizontalScrollView', 'hscroll', false],
      ['androidx.constraintlayout.widget.ConstraintLayout', 'constraint', false],
      ['androidx.recyclerview.widget.RecyclerView', 'list_placeholder', false],
      ['com.google.android.material.card.MaterialCardView', 'material_container', false],
      ['com.google.android.material.button.MaterialButton', 'button', false],
      ['androidx.compose.ui.platform.ComposeView', 'compose_placeholder', true],
      ['android.webkit.WebView', 'unsupported_placeholder', true],
      ['com.acme.widgets.CustomChartView', 'custom_view_placeholder', true],
    ] as const;

    assert.ok(WIDGET_RENDERER_REGISTRY.length >= 18);
    for (const [tag, expectedKey, expectedUnsupported] of requiredTags) {
      const cap = resolveWidgetCapability(tag);
      assert.equal(cap.rendererKey, expectedKey, `Expected ${tag} -> ${expectedKey}`);
      assert.equal(cap.isUnsupported, expectedUnsupported, `Expected ${tag} isUnsupported=${expectedUnsupported}`);
      assert.ok(cap.supportedAttributes.length > 0, `${tag} must declare supportedAttributes`);
      assert.ok(cap.approximationLimits.length > 0, `${tag} must declare approximationLimits`);
      assert.ok(cap.fallbackStrategy.length > 0, `${tag} must declare fallbackStrategy`);
      assert.ok(cap.sourceLinkHint.length > 0, `${tag} must declare sourceLinkHint`);
    }
  });

  it('tracks accurate 1-based sourceLine numbers even when XML declarations and comments span multiple lines', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<!--
  multi-line
  comment block
-->
<LinearLayout android:orientation="vertical">
  <TextView android:text="Line 7" />
  <Button android:text="Line 8" />
</LinearLayout>`;

    const parsed = parseXmlDocumentSafe(xml);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.root.sourceLine, 6);
    assert.equal(parsed.root.children[0].sourceLine, 7);
    assert.equal(parsed.root.children[1].sourceLine, 8);
  });

  it('never hides sibling widgets when WebView, ComposeView, or custom views appear in the same layout', () => {
    const xml = `<LinearLayout android:orientation="vertical">
  <TextView android:id="@+id/header" android:text="Header stays visible" />
  <WebView android:id="@+id/browser" />
  <androidx.compose.ui.platform.ComposeView android:id="@+id/compose_slot" />
  <com.example.ui.SparklineChart android:id="@+id/custom_chart" />
  <Button android:id="@+id/cta" android:text="Continue" />
</LinearLayout>`;

    const compiled = compileLayoutToIr(TEST_SCREEN, xml, [], DEFAULT_DEVICE_PROFILE);
    assert.ok(compiled.root);
    assert.equal(compiled.root.children.length, 5);

    const [header, web, compose, custom, cta] = compiled.root.children;
    assert.equal(header.isUnsupported, false);
    assert.equal(header.resolvedProps.text, 'Header stays visible');
    assert.equal(header.rendererId, 'text_view');

    assert.equal(web.isUnsupported, true);
    assert.equal(web.rendererId, 'unsupported_runtime');
    assert.equal(compose.isUnsupported, true);
    assert.equal(compose.rendererId, 'compose_placeholder');
    assert.equal(custom.isUnsupported, true);
    assert.equal(custom.rendererId, 'custom_view_placeholder');

    assert.equal(cta.isUnsupported, false);
    assert.equal(cta.resolvedProps.text, 'Continue');
    assert.equal(cta.supportTier, 'FULL_STATIC');

    const registryDiags = compiled.diagnostics.filter((d) => d.stage === 'REGISTRY');
    assert.equal(registryDiags.length, 3);
    for (const d of registryDiags) {
      assert.equal(d.sourceLocation?.layoutPath, 'res/layout/activity_main.xml');
      assert.ok(typeof d.sourceLocation?.line === 'number' && d.sourceLocation.line > 1);
      assert.ok(d.recoveryAction?.label);
    }
  });

  it('emits structured LAYOUT_ENGINE diagnostics for ConstraintLayout children missing anchors', () => {
    const xml = `<androidx.constraintlayout.widget.ConstraintLayout>
  <TextView
    android:id="@+id/anchored"
    android:text="OK"
    app:layout_constraintStart_toStartOf="parent"
    app:layout_constraintTop_toTopOf="parent" />
  <Button
    android:id="@+id/unanchored"
    android:text="Needs top/bottom"
    app:layout_constraintStart_toStartOf="parent"
    tools:layout_editor_absoluteY="120dp" />
  <androidx.constraintlayout.widget.Guideline android:id="@+id/guide" />
</androidx.constraintlayout.widget.ConstraintLayout>`;

    const compiled = compileLayoutToIr(TEST_SCREEN, xml, [], DEFAULT_DEVICE_PROFILE);
    assert.ok(compiled.root);
    assert.equal(compiled.root.children.length, 3);

    const constraintDiags = compiled.diagnostics.filter(
      (d) => d.code === 'PREVIEW_CONSTRAINT_INCOMPLETE',
    );
    assert.equal(constraintDiags.length, 1);
    assert.equal(constraintDiags[0].stage, 'LAYOUT_ENGINE');
    assert.equal(constraintDiags[0].sourceLocation?.layoutPath, 'res/layout/activity_main.xml');
    assert.match(constraintDiags[0].message, /unanchored/);
    assert.match(constraintDiags[0].message, /vertical/);
    assert.ok(constraintDiags[0].recoveryAction?.target === 'EXPLORER_XML');

    const helperDirect = evaluateConstraintLayoutDiagnostics({
      layoutPath: 'res/layout/test.xml',
      children: [{ nodeId: 'n1', tag: 'androidx.constraintlayout.widget.Barrier', attributes: {} }],
    });
    assert.equal(helperDirect.length, 0);

    const built = buildLayoutDiagnostic({
      severity: 'WARN',
      code: 'PREVIEW_CONSTRAINT_INCOMPLETE',
      stage: 'LAYOUT_ENGINE',
      message: 'missing anchor',
    });
    assert.equal(built.stage, 'LAYOUT_ENGINE');
  });

  it('compiles RecyclerView placeholders and Material containers with declarative renderer metadata', () => {
    const xml = `<com.google.android.material.card.MaterialCardView>
  <androidx.recyclerview.widget.RecyclerView
    android:id="@+id/feed_list"
    app:layoutManager="androidx.recyclerview.widget.LinearLayoutManager"
    tools:listitem="@layout/item_feed"
    tools:itemCount="4" />
</com.google.android.material.card.MaterialCardView>`;

    const compiled = compileLayoutToIr(TEST_SCREEN, xml, [], DEFAULT_DEVICE_PROFILE);
    assert.ok(compiled.root);
    assert.equal(compiled.root.rendererId, 'material_container');
    assert.equal(compiled.root.supportTier, 'APPROXIMATED');

    const listNode = compiled.root.children[0];
    assert.equal(listNode.rendererId, 'list_placeholder');
    assert.equal(listNode.supportTier, 'PLACEHOLDER');
    assert.equal(listNode.isUnsupported, false);
    assert.equal(listNode.attributes['tools:listitem'], '@layout/item_feed');

    const screenSrc = readFileSync(
      join(process.cwd(), 'src', 'screens', 'ReconstructedPreviewScreen.tsx'),
      'utf8',
    );
    assert.match(screenSrc, /RENDERER_HANDLERS/);
    assert.match(screenSrc, /resolveWidgetCapability\(/);
    assert.match(screenSrc, /\[LIST PLACEHOLDER\]/);
    assert.match(screenSrc, /\[CUSTOM VIEW\]/);
    assert.match(screenSrc, /ConstraintLayout · constraint warn/);
    assert.match(screenSrc, /renderChildSafely/);
    assert.match(screenSrc, /d\.recoveryAction/);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ALLOWED_ACCESSIBILITY_ACTIONS,
  BLOCKED_CONSENT_PACKAGES,
  MAX_HIERARCHY_DEPTH,
  MAX_HIERARCHY_NODES,
  canPerformAccessibilityAction,
  isPackageAllowedForAccessibility,
  sanitizeAccessibilityHierarchy,
  type RawAccessibilityNode,
} from '../accessibilityPolicy';

interface InjectorModule {
  validateInjectedManifestHygiene: (manifestXml: string) => { valid: boolean; errors: string[] };
  injectAndroidPlugins: (
    repoRoot: string,
    options?: {
      enableShizuku?: boolean;
      enableAccessibility?: boolean;
      enableScreenCapture?: boolean;
    },
  ) => {
    copiedFiles: string[];
    copiedReceivers: string[];
    copiedServices: string[];
    copiedXmlResources: string[];
    accessibilityEnabled: boolean;
  };
}

const PKG_REL = join('android', 'app', 'src', 'main', 'java', 'com', 'aistudio', 'apkinspector', 'vkmqtr');

function copyRealDir(src: string, dest: string) {
  if (!existsSync(src)) return;
  mkdirSync(dest, { recursive: true });
  for (const file of readdirSync(src)) {
    writeFileSync(join(dest, file), readFileSync(join(src, file), 'utf8'));
  }
}

describe('Local Execution Batch 12: Kotlin ReaAccessibilityService & XML Config', () => {
  it('enforces strict target-package scoping and blocks all 7 consent/system packages', () => {
    const target = 'com.example.target';

    assert.equal(BLOCKED_CONSENT_PACKAGES.size, 7);
    assert.equal(isPackageAllowedForAccessibility(target, target), true);
    assert.equal(isPackageAllowedForAccessibility(null, target), false);
    assert.equal(isPackageAllowedForAccessibility('', target), false);
    assert.equal(isPackageAllowedForAccessibility(target, null), false);
    assert.equal(isPackageAllowedForAccessibility(target, 'not a valid package!'), false);
    assert.equal(isPackageAllowedForAccessibility('com.example.other', target), false);
    assert.equal(isPackageAllowedForAccessibility('com.example.target.evil', target), false);

    for (const blocked of BLOCKED_CONSENT_PACKAGES) {
      assert.equal(isPackageAllowedForAccessibility(blocked, target), false, `Must block ${blocked}`);
      assert.equal(isPackageAllowedForAccessibility(blocked.toUpperCase(), target), false, `Must block ${blocked.toUpperCase()}`);
      assert.equal(isPackageAllowedForAccessibility(blocked, blocked), false, `Must block self-target ${blocked}`);
    }
  });

  it('masks sensitive fields, redacts normal node text, and enforces bounded depth/node caps', () => {
    const nodes: RawAccessibilityNode[] = [
      {
        depth: 0,
        className: 'android.widget.EditText',
        viewId: 'com.example.target:id/password_input',
        text: 'SuperSecretPass!99',
        isPassword: true,
      },
      {
        depth: 1,
        className: 'android.widget.EditText',
        hint: 'Enter your OTP verification code',
        text: '482910',
      },
      {
        depth: 1,
        className: 'android.widget.EditText',
        contentDescription: 'Card number',
        text: '4111-1111-1111-1234',
      },
      {
        depth: 1,
        className: 'android.widget.TextView',
        text: 'Contact support@example.com with token=sk-live-secret123456',
        contentDescription: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.aaa.bbb',
        clickable: true,
      },
      {
        depth: MAX_HIERARCHY_DEPTH + 1,
        className: 'android.widget.TextView',
        text: 'Too deep node',
      },
    ];

    const summary = sanitizeAccessibilityHierarchy('com.example.target', nodes);
    assert.equal(summary.ok, true);
    assert.equal(summary.evidenceType, 'OBSERVED_TARGET_APP');
    assert.equal(summary.truncated, true);
    assert.equal(summary.nodeCount, 4);
    assert.equal(summary.sensitiveNodesBlocked, 3);

    for (const idx of [0, 1, 2]) {
      assert.equal(summary.nodes[idx].sensitiveFieldBlocked, true);
      assert.equal(summary.nodes[idx].text, '[REDACTED_SENSITIVE_FIELD]');
    }
    assert.doesNotMatch(summary.nodes[3].text ?? '', /secret123456/);
    assert.doesNotMatch(summary.nodes[3].text ?? '', /support@example\.com/);
    assert.doesNotMatch(summary.nodes[3].contentDescription ?? '', /eyJhbGci/);
    assert.equal(summary.nodes[3].redacted, true);

    const overflowNodes: RawAccessibilityNode[] = Array.from({ length: MAX_HIERARCHY_NODES + 15 }, (_, i) => ({
      depth: 1,
      className: 'android.widget.TextView',
      text: `Item ${i}`,
    }));
    const capped = sanitizeAccessibilityHierarchy('com.example.target', overflowNodes);
    assert.equal(capped.nodeCount, MAX_HIERARCHY_NODES);
    assert.equal(capped.truncated, true);
  });

  it('restricts scoped actions to the 5 allowlisted actions on the bound target only', () => {
    const target = 'com.example.target';
    assert.deepEqual([...ALLOWED_ACCESSIBILITY_ACTIONS], [
      'CLICK_NODE',
      'SCROLL_FORWARD',
      'SCROLL_BACKWARD',
      'GLOBAL_BACK',
      'GLOBAL_HOME',
    ]);

    for (const action of ALLOWED_ACCESSIBILITY_ACTIONS) {
      assert.equal(canPerformAccessibilityAction(action, target, target).allowed, true);
      const offTarget = canPerformAccessibilityAction(action, 'com.android.packageinstaller', target);
      assert.equal(offTarget.allowed, false);
      assert.equal(offTarget.reasonCode, 'CONSENT_REQUIRED');
    }

    const unknown = canPerformAccessibilityAction('TYPE_TEXT', target, target);
    assert.equal(unknown.allowed, false);
    assert.equal(unknown.reasonCode, 'UNKNOWN_OPERATION_ID');

    const shell = canPerformAccessibilityAction('EXECUTE_SHELL', target, target);
    assert.equal(shell.allowed, false);
    assert.equal(shell.reasonCode, 'UNKNOWN_OPERATION_ID');
  });

  it('maintains security invariants across ReaAccessibilityService.kt and XML config', () => {
    const kt = readFileSync('native/android/services/ReaAccessibilityService.kt', 'utf8');
    const xml = readFileSync('native/android/res/xml/rea_accessibility_service_config.xml', 'utf8');

    // Zero keylogging and zero gesture/key-event interception
    assert.match(kt, /TYPE_VIEW_TEXT_CHANGED/);
    assert.match(kt, /if \(event\.eventType == AccessibilityEvent\.TYPE_VIEW_TEXT_CHANGED\) return/);
    assert.equal(/typeViewTextChanged/i.test(xml), false);
    assert.match(xml, /android:canPerformGestures="false"/);
    assert.match(xml, /android:canRequestFilterKeyEvents="false"/);
    assert.match(xml, /android:canRetrieveWindowContent="true"/);

    // Memory & lifecycle cleanup
    assert.match(kt, /safeRecycle\(/);
    assert.match(kt, /override fun onUnbind\(/);
    assert.match(kt, /override fun onDestroy\(/);
    assert.match(kt, /override fun onInterrupt\(/);
    assert.match(kt, /deactivateSession\(\)/);

    // Bounded hierarchy & consent-package parity
    assert.match(kt, new RegExp(`MAX_HIERARCHY_NODES = ${MAX_HIERARCHY_NODES}`));
    assert.match(kt, new RegExp(`MAX_HIERARCHY_DEPTH = ${MAX_HIERARCHY_DEPTH}`));
    for (const pkg of BLOCKED_CONSENT_PACKAGES) {
      assert.ok(kt.includes(`"${pkg}"`), `Kotlin service missing blocked package ${pkg}`);
    }

    // Zero shell execution or forbidden permissions
    assert.equal(/Runtime\.getRuntime|ProcessBuilder|executeShell|WRITE_SECURE_SETTINGS|READ_LOGS|QUERY_ALL_PACKAGES/i.test(kt), false);
  });

  it('injects ReaAccessibilityService.kt and XML config idempotently with hygiene checks', async () => {
    const mod = (await import('../../../../scripts/inject-android-plugins.mjs')) as InjectorModule;
    const tempRoot = mkdtempSync(join(tmpdir(), 'rea-batch12-a11y-'));
    try {
      const repoRoot = process.cwd();
      copyRealDir(join(repoRoot, 'native', 'android', 'plugins'), join(tempRoot, 'native', 'android', 'plugins'));
      copyRealDir(join(repoRoot, 'native', 'android', 'receivers'), join(tempRoot, 'native', 'android', 'receivers'));
      copyRealDir(join(repoRoot, 'native', 'android', 'services'), join(tempRoot, 'native', 'android', 'services'));
      copyRealDir(join(repoRoot, 'native', 'android', 'res', 'xml'), join(tempRoot, 'native', 'android', 'res', 'xml'));

      const pkgDir = join(tempRoot, PKG_REL);
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(
        join(tempRoot, 'android', 'build.gradle'),
        `buildscript {\n    dependencies {\n        classpath 'com.android.tools.build:gradle:9.0.0'\n    }\n}\n`,
      );
      writeFileSync(join(tempRoot, 'android', 'variables.gradle'), `ext {\n    compileSdkVersion = 35\n}\n`);
      writeFileSync(
        join(tempRoot, 'android', 'app', 'build.gradle'),
        `apply plugin: 'com.android.application'\nandroid {\n    compileSdk = rootProject.ext.compileSdkVersion\n    compileOptions {\n        sourceCompatibility JavaVersion.VERSION_21\n        targetCompatibility JavaVersion.VERSION_21\n    }\n}\n`,
      );
      writeFileSync(
        join(pkgDir, 'MainActivity.kt'),
        `package com.aistudio.apkinspector.vkmqtr\n\nimport com.getcapacitor.BridgeActivity\n\nclass MainActivity : BridgeActivity() {}\n`,
      );
      const manifestPath = join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
      writeFileSync(
        manifestPath,
        `<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:label="REA">\n    </application>\n</manifest>\n`,
      );

      const first = mod.injectAndroidPlugins(tempRoot, { enableAccessibility: true });
      assert.equal(first.accessibilityEnabled, true);
      assert.ok(first.copiedServices.includes('ReaAccessibilityService.kt'));
      assert.ok(first.copiedXmlResources.includes('rea_accessibility_service_config.xml'));

      const copiedKt = join(pkgDir, 'services', 'ReaAccessibilityService.kt');
      const copiedXml = join(tempRoot, 'android', 'app', 'src', 'main', 'res', 'xml', 'rea_accessibility_service_config.xml');
      assert.equal(existsSync(copiedKt), true);
      assert.equal(existsSync(copiedXml), true);

      const manifestAfterFirst = readFileSync(manifestPath, 'utf8');
      assert.match(manifestAfterFirst, /BIND_ACCESSIBILITY_SERVICE/);
      assert.match(manifestAfterFirst, /android:exported="false"/);
      assert.match(manifestAfterFirst, /@xml\/rea_accessibility_service_config/);
      const hygiene = mod.validateInjectedManifestHygiene(manifestAfterFirst);
      assert.equal(hygiene.valid, true, hygiene.errors.join('; '));

      // Re-run must be byte-for-byte idempotent
      mod.injectAndroidPlugins(tempRoot, { enableAccessibility: true });
      const manifestAfterSecond = readFileSync(manifestPath, 'utf8');
      assert.equal(manifestAfterSecond, manifestAfterFirst);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildObservedToolProbesFromBridge,
  buildSigningPromptSummary,
  evaluateBuildStudioAssessment,
  validateEphemeralSigningPrompt,
} from '../features/apkBuild/buildStudioController';
import type { UnifiedBuildCapabilityProbe } from '../features/apkBuild/buildExecutionBridge';

describe('Batch 4 — Build Studio UI Execution & Signing Prompt Wiring', () => {
  it('maps native dexAndSignReady + missing libaapt2.so truthfully into capability registry', () => {
    const caps: UnifiedBuildCapabilityProbe = {
      nativeAvailable: true,
      nativeToolchain: {
        pluginId: 'ReaApkBuilder',
        pluginVersion: '2.0.0',
        zipPackReady: true,
        zipAlignReady: true,
        smaliReady: true,
        baksmaliReady: true,
        aapt2Ready: false,
        apksigReady: true,
        dexAndSignReady: true,
        fullLocalBuildReady: false,
        rootRequired: false,
        evidenceType: 'OBSERVED_DEVICE',
      },
      deviceProbe: null,
      hostEnabled: false,
      hostHealth: null,
      recommendedTarget: 'NATIVE_ANDROID_JVM',
      dexAndSignReady: true,
      fullLocalBuildReady: false,
      hostWorkerReady: false,
      summary: 'dexAndSignReady=true; aapt2Ready=false',
    };

    const probes = buildObservedToolProbesFromBridge(caps);
    const byId = new Map(probes.map((p) => [p.toolId, p]));
    assert.equal(byId.get('smali_assemble')?.verified, true);
    assert.equal(byId.get('apk_sign')?.verified, true);
    assert.equal(byId.get('resource_compile')?.verified, false);
    assert.equal(byId.get('manifest_link')?.verified, false);

    const assessment = evaluateBuildStudioAssessment({
      platform: 'android',
      sdkInt: 35,
      release: '15',
      availableStorageBytes: 2 * 1024 * 1024 * 1024,
      estimatedRamMb: 1024,
      observedToolProbes: probes,
      mode: 'incremental',
      project: null,
      jobId: 'job_probe_native',
    });
    assert.equal(assessment.registry.canExecuteFullLocalBuild, false);
    assert.equal(assessment.registry.tools.resource_compile.status, 'BLOCKED_DEPENDENCY');
    assert.equal(assessment.registry.tools.apk_sign.status, 'VERIFIED');
  });

  it('promotes missing resource_compile and manifest_link only when isolated host worker reports them ready', () => {
    const caps: UnifiedBuildCapabilityProbe = {
      nativeAvailable: false,
      nativeToolchain: null,
      deviceProbe: null,
      hostEnabled: true,
      hostHealth: {
        reachable: true,
        toolchainVersion: 'build-tools-35.0.0',
        supportedTools: ['java', 'aapt2', 'apktool', 'smali', 'baksmali', 'zipalign', 'apksigner'],
        error: null,
      },
      recommendedTarget: 'OPTIONAL_HOST_WORKER',
      dexAndSignReady: false,
      fullLocalBuildReady: false,
      hostWorkerReady: true,
      summary: 'Isolated host rebuild worker reachable.',
    };

    const probes = buildObservedToolProbesFromBridge(caps);
    assert.ok(probes.every((p) => p.verified && p.evidenceType === 'OBSERVED_HOST'));

    const assessment = evaluateBuildStudioAssessment({
      platform: 'web',
      sdkInt: null,
      release: null,
      availableStorageBytes: 1024 * 1024 * 1024,
      estimatedRamMb: 1024,
      observedToolProbes: probes,
      mode: 'incremental',
      project: null,
      jobId: 'job_probe_host',
    });
    assert.equal(assessment.registry.canExecuteHostWorkerBuild, true);
    assert.equal(assessment.feasibility.outcome, 'REQUIRES_HOST_WORKER');
  });

  it('validates ephemeral signing prompt strictly and excludes passwords from display summary', () => {
    const ksRes = validateEphemeralSigningPrompt({
      custodyMode: 'ANDROID_KEYSTORE',
      keyAlias: 'rea_debug_key',
      storePassword: 'ignored-password',
    });
    assert.equal(ksRes.ok, true);
    if (ksRes.ok) {
      assert.equal('storePassword' in ksRes.sanitized, false);
    }

    assert.equal(
      validateEphemeralSigningPrompt({
        custodyMode: 'USER_KEYSTORE_FILE',
        keyAlias: 'release',
        keystoreRelativePath: '../escape/release.jks',
        storePassword: 'secret',
      }).ok,
      false,
    );

    assert.equal(
      validateEphemeralSigningPrompt({
        custodyMode: 'USER_KEYSTORE_FILE',
        keyAlias: 'release',
        keystoreRelativePath: 'keys/release.txt',
        storePassword: 'secret',
      }).ok,
      false,
    );

    assert.equal(
      validateEphemeralSigningPrompt({
        custodyMode: 'USER_KEYSTORE_FILE',
        keyAlias: 'release',
        keystoreRelativePath: 'keys/release.jks',
        storePassword: '',
      }).ok,
      false,
    );

    const validUser = validateEphemeralSigningPrompt({
      custodyMode: 'USER_KEYSTORE_FILE',
      keyAlias: 'release_v2',
      keystoreRelativePath: 'keys/release.jks',
      storePassword: 'EphemeralPassword!99',
    });
    assert.equal(validUser.ok, true);
    const summary = buildSigningPromptSummary({
      custodyMode: 'USER_KEYSTORE_FILE',
      keyAlias: 'release_v2',
      keystoreRelativePath: 'keys/release.jks',
    });
    assert.ok(summary.includes('release.jks'));
    assert.ok(!summary.includes('EphemeralPassword!99'));
  });

  it('portals EphemeralSigningPromptModal and HostWorkerSessionModal to document.body and avoids localStorage/sessionStorage', () => {
    const modalSrc = readFileSync('src/components/apkBuild/EphemeralSigningPromptModal.tsx', 'utf8');
    const hostModalSrc = readFileSync('src/components/apkBuild/HostWorkerSessionModal.tsx', 'utf8');
    const panelSrc = readFileSync('src/components/apkBuild/BuildStudioPanel.tsx', 'utf8');

    assert.match(modalSrc, /createPortal\(/);
    assert.match(modalSrc, /document\.body/);
    assert.doesNotMatch(modalSrc, /localStorage|sessionStorage|indexedDB/i);
    assert.match(hostModalSrc, /createPortal\(/);
    assert.match(hostModalSrc, /document\.body/);
    assert.doesNotMatch(hostModalSrc, /localStorage|sessionStorage|indexedDB/i);
    assert.doesNotMatch(panelSrc, /localStorage|sessionStorage/);
    assert.match(panelSrc, /createBuildPersistenceStore/);
    assert.match(panelSrc, /createBuildExecutionBridge/);
    assert.match(panelSrc, /prepareVerifiedInstall/);
    assert.match(panelSrc, /EphemeralSigningPromptModal/);
    assert.match(panelSrc, /HostWorkerSessionModal/);
    assert.match(panelSrc, /overflow-x-auto shrink-0/);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { InspectorProject } from '../core/models';
import type { VisibleInstalledApp } from '../core/providers/providerContracts';
import {
  INSTALLED_APPS_PRIVACY_WARNING,
  exportInstalledAppsInventoryJson,
  filterInstalledApps,
  linkInstalledAppToProjects,
} from '../features/installedApps/installedAppsModel';
import {
  buildCoverageSummary,
  fromSecurityFindings,
} from '../features/analysis/analysisFindings';
import {
  exportSecurityReport,
  exportSecurityReportCsv,
  exportSecurityReportHtml,
  type StaticSecurityAnalysisResult,
} from './securityPostureEngine';

function makeProject(overrides: Partial<InspectorProject>): InspectorProject {
  return {
    id: 'proj_1',
    name: 'Demo App',
    containerType: 'APK',
    packageNameHint: 'com.example.app',
    versionName: '2.0.0',
    versionCode: 20,
    minSdkVersion: 26,
    targetSdkVersion: 35,
    dexCount: 1,
    splitCount: 1,
    nativeAbis: ['arm64-v8a'],
    validationStatus: 'VALID',
    latestExtractionVersion: 1,
    createdAtEpochMs: 1_700_000_000_000,
    lastOpenedAtEpochMs: 1_700_000_000_000,
    tags: [],
    notes: '',
    fileMetadata: {
      sourceUriLabel: 'local',
      displayName: 'demo.apk',
      byteSize: 1024,
      mimeType: 'application/vnd.android.package-archive',
      sha256Hex: 'a'.repeat(64),
    },
    ...overrides,
  };
}

const SAMPLE_APPS: VisibleInstalledApp[] = [
  {
    packageName: 'com.example.app',
    label: 'Example App',
    versionName: '2.0.0',
    versionCode: 20,
    targetSdk: 35,
    isSystemApp: false,
    installerSource: 'com.android.vending',
    canLaunch: true,
  },
  {
    packageName: 'com.android.settings',
    label: 'Settings',
    versionName: '15',
    versionCode: 35,
    targetSdk: 35,
    isSystemApp: true,
    installerSource: null,
    canLaunch: true,
  },
];

describe('Phase 7 (P1-01, P1-03, P1-04): Installed Apps, Unified Findings & Redacted Reports', () => {
  it('filters visible installed apps by query and user/system classification', () => {
    assert.equal(filterInstalledApps(SAMPLE_APPS, '', 'ALL').length, 2);
    assert.deepEqual(
      filterInstalledApps(SAMPLE_APPS, '', 'USER').map((a) => a.packageName),
      ['com.example.app'],
    );
    assert.deepEqual(
      filterInstalledApps(SAMPLE_APPS, '', 'SYSTEM').map((a) => a.packageName),
      ['com.android.settings'],
    );
    assert.deepEqual(
      filterInstalledApps(SAMPLE_APPS, 'example', 'ALL').map((a) => a.packageName),
      ['com.example.app'],
    );
  });

  it('links installed apps strictly by exact package and versionCode without guessing', () => {
    const exact = linkInstalledAppToProjects(SAMPLE_APPS[0], [makeProject({ versionCode: 20 })]);
    assert.equal(exact.status, 'EXACT_VERSION_MATCH');
    assert.equal(exact.projectId, 'proj_1');

    const diffVer = linkInstalledAppToProjects(SAMPLE_APPS[0], [makeProject({ versionCode: 19, versionName: '1.9.0' })]);
    assert.equal(diffVer.status, 'PACKAGE_MATCH_DIFF_VERSION');

    const unlinked = linkInstalledAppToProjects(SAMPLE_APPS[1], [makeProject({ packageNameHint: 'com.example.app' })]);
    assert.equal(unlinked.status, 'UNLINKED');
    assert.equal(unlinked.projectId, null);
  });

  it('exports visible installed apps inventory JSON with privacy and visibility warnings', () => {
    const json = exportInstalledAppsInventoryJson(
      SAMPLE_APPS,
      'Filtered by <queries>',
      '2026-12-25T04:00:00.000Z',
    );
    const parsed = JSON.parse(json) as Record<string, unknown>;
    assert.equal(parsed.privacyWarning, INSTALLED_APPS_PRIVACY_WARNING);
    assert.equal(parsed.visibilityNote, 'Filtered by <queries>');
    assert.equal(parsed.totalApps, 2);
    assert.equal(parsed.evidenceOrigin, 'DEVICE_COMPANION');
  });

  it('adapts security findings and missing evidence into unified AnalysisFinding records', () => {
    const analysis: StaticSecurityAnalysisResult = {
      analyzedAtEpochMs: 1_700_000_000_000,
      caveat: 'Static indicators only; not malware verdict.',
      missingEvidence: ['ELF section headers missing'],
      findings: [
        {
          findingId: 'MAN-001::app',
          ruleId: 'MAN-001',
          ruleVersion: '1.0',
          category: 'MANIFEST_EXPOSURE',
          severity: 'HIGH',
          confidence: 'CONFIRMED_FACT',
          title: 'Debuggable enabled',
          explanation: 'android:debuggable="true"',
          evidence: [{ artifactPath: 'AndroidManifest.xml', lineOrOffset: 'application', snippet: 'debuggable=true' }],
          detectionMethod: 'attribute',
          limitations: 'May be dev build',
          affectedComponent: 'com.example.app',
          remediation: 'Disable debuggable for release',
          falsePositiveNote: 'Expected for QA',
        },
        {
          findingId: 'MAN-004::svc',
          ruleId: 'MAN-004',
          ruleVersion: '1.0',
          category: 'COMPONENT_EXPOSURE',
          severity: 'MEDIUM',
          confidence: 'HEURISTIC',
          title: 'Exported service',
          explanation: 'Exported=true',
          evidence: [{ artifactPath: 'AndroidManifest.xml', lineOrOffset: 'service', snippet: 'exported=true' }],
          detectionMethod: 'heuristic',
          limitations: 'Custom permission unchecked',
          affectedComponent: 'service:com.example.Sync',
          remediation: 'Review exposure',
          falsePositiveNote: 'May be intentional',
        },
      ],
    };

    const unified = fromSecurityFindings(analysis, '1.2.0');
    assert.equal(unified.length, 3);
    assert.equal(unified[0].status, 'CONFIRMED');
    assert.equal(unified[0].confidence, 'HIGH');
    assert.equal(unified[1].status, 'POTENTIAL');
    assert.equal(unified[1].confidence, 'MEDIUM');
    assert.equal(unified[2].status, 'NOT_ENOUGH_DATA');

    const summary = buildCoverageSummary(unified);
    assert.equal(summary.confirmedCount, 1);
    assert.equal(summary.potentialCount, 1);
    assert.equal(summary.notEnoughDataCount, 1);
    assert.match(summary.coverageCaveat, /never proves safety/i);
  });

  it('exports redacted CSV (neutralizing formula injection) and escaped zero-script HTML reports', () => {
    const hostileAnalysis: StaticSecurityAnalysisResult = {
      analyzedAtEpochMs: 1_700_000_000_000,
      caveat: 'Static only.',
      missingEvidence: ['Missing <img src=x onerror=alert(1)>'],
      findings: [
        {
          findingId: 'F1',
          ruleId: 'NET-001',
          ruleVersion: '1.0',
          category: 'NETWORK_CONFIG',
          severity: 'LOW',
          confidence: 'HEURISTIC',
          title: '=SUM(1,2)<script>alert(1)</script>',
          explanation: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def',
          evidence: [{ artifactPath: 'classes.dex', lineOrOffset: 'Lfoo;', snippet: 'Authorization: Bearer secret_token_123456' }],
          detectionMethod: 'scan',
          limitations: 'Static string only',
          affectedComponent: '+cmd|evil',
          remediation: 'Use HTTPS',
          falsePositiveNote: 'Test URL',
        },
      ],
    };

    const csv = exportSecurityReportCsv(hostileAnalysis);
    assert.match(csv, /"'=SUM\(1,2\)/);
    assert.match(csv, /"'\+cmd\|evil"/);
    assert.equal(csv.includes('secret_token_123456'), false);
    assert.equal(exportSecurityReport(hostileAnalysis, 'csv'), csv);

    const html = exportSecurityReportHtml(hostileAnalysis, { sourceSha256: 'b'.repeat(64) });
    assert.equal(/<script\b/i.test(html), false);
    assert.equal(html.includes('<img src=x'), false);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(html, /Source SHA-256:/);
    assert.equal(exportSecurityReport(hostileAnalysis, 'html'), exportSecurityReportHtml(hostileAnalysis));
  });

  it('keeps InstalledAppsScreen free of fake app lists and QUERY_ALL_PACKAGES', () => {
    const src = readFileSync('src/screens/InstalledAppsScreen.tsx', 'utf8');
    assert.match(src, /listVisibleApps/);
    assert.match(src, /Native Installed-App Query Unavailable/);
    assert.equal(/SampleApp|FakeApp|mockApps/i.test(src), false);
  });
});

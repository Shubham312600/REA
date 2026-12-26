import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  OPERATION_REGISTRY,
  REGISTERED_OPERATION_IDS,
  isModeSufficient,
  validateOperationRequest,
  type OperationAuditRecord,
} from '../providers/operationRegistry';
import { createStandardAndroidProvider } from '../providers/standardAndroidProvider';
import {
  createShizukuProvider,
  type ShizukuNativeBridge,
  type ShizukuNativeStatus,
} from '../providers/shizukuProvider';

function makeShizukuBridge(
  status: ShizukuNativeStatus,
  overrides: Partial<ShizukuNativeBridge> = {},
): ShizukuNativeBridge {
  return {
    getStatus: async () => status,
    checkCapability: async () => ({ supported: true }),
    invokeRegisteredOperation: async () => ({ ok: true }),
    ...overrides,
  };
}

describe('Local Execution Batch 4: Safe Operation Registry & Provider Contracts', () => {
  it('defines all 8 allowlisted operations with caps and keeps CLEAR_DATA disabled by default', () => {
    assert.equal(REGISTERED_OPERATION_IDS.length, 8);
    for (const id of REGISTERED_OPERATION_IDS) {
      const spec = OPERATION_REGISTRY[id];
      assert.equal(spec.id, id);
      assert.ok(spec.maxTimeoutMs > 0);
      assert.ok(spec.maxResponseBytes > 0);
    }
    assert.equal(OPERATION_REGISTRY.PACKAGE_CLEAR_DATA_SELECTED.disabledByDefault, true);
    assert.equal(OPERATION_REGISTRY.PACKAGE_CLEAR_DATA_SELECTED.confirmation, 'STRONG_CONFIRM');
    assert.equal(isModeSufficient('SHIZUKU_ROOT', 'SHIZUKU_ADB'), true);
    assert.equal(isModeSufficient('STANDARD', 'SHIZUKU_ADB'), false);
  });

  it('rejects unknown ops, forbidden shell keys, unexpected extra keys, and invalid package names', () => {
    const unknown = validateOperationRequest({ operationId: 'RUN_SHELL' });
    assert.equal(unknown.ok, false);
    if (!unknown.ok) assert.equal(unknown.code, 'UNKNOWN_OPERATION_ID');

    const forbidden = validateOperationRequest({
      operationId: 'PACKAGE_GET_DETAILS',
      args: { packageName: 'com.example.app', command: 'pm list packages' },
    });
    assert.equal(forbidden.ok, false);
    if (!forbidden.ok) assert.equal(forbidden.code, 'FORBIDDEN_PAYLOAD_KEY');

    const extra = validateOperationRequest({
      operationId: 'DEVICE_RESOURCE_SNAPSHOT',
      args: { surprise: true },
    });
    assert.equal(extra.ok, false);
    if (!extra.ok) assert.equal(extra.code, 'INVALID_ARGUMENT');

    const badPkg = validateOperationRequest({
      operationId: 'PACKAGE_FORCE_STOP_SELECTED',
      args: { packageName: 'bad;pkg' },
    });
    assert.equal(badPkg.ok, false);
    if (!badPkg.ok) assert.equal(badPkg.code, 'INVALID_PACKAGE_NAME');

    const logValid = validateOperationRequest({
      operationId: 'LOGCAT_READ_BOUNDED',
      args: { packageName: 'com.example.app', maxLines: 50, minLevel: 'W' },
    });
    assert.equal(logValid.ok, true);
  });

  it('keeps provider sources completely free of executeShell or arbitrary command execution', () => {
    const files = [
      'src/features/localExecution/providers/operationRegistry.ts',
      'src/features/localExecution/providers/standardAndroidProvider.ts',
      'src/features/localExecution/providers/shizukuProvider.ts',
    ];
    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      assert.equal(/executeShell\s*\(/.test(src), false, `executeShell found in ${file}`);
      assert.equal(/child_process|Runtime\.getRuntime/.test(src), false, `process exec found in ${file}`);
    }
  });

  it('handles Standard provider ops truthfully, rejects privileged ops, and enforces byte caps', async () => {
    const audits: OperationAuditRecord[] = [];
    const offline = createStandardAndroidProvider(null);
    const offlineRes = await offline.execute({ operationId: 'DEVICE_RESOURCE_SNAPSHOT' });
    assert.equal(offlineRes.ok, false);
    assert.equal(offlineRes.errorCode, 'NATIVE_BRIDGE_UNAVAILABLE');

    const provider = createStandardAndroidProvider({
      listVisibleApps: async () => ({ apps: [{ packageName: 'com.example.a' }] }),
      getPackageDetails: async (pkg) => ({ packageName: pkg, versionName: '1.0' }),
      getInstallSessionStatus: async (id) => ({ sessionId: id, statusCode: 'SUCCESS' }),
      getResourceSnapshot: async () => ({ big: 'x'.repeat(40_000) }),
    });

    const probeList = await provider.probeCapability('PACKAGE_LIST_LAUNCHER_VISIBLE', 35);
    assert.equal(probeList.state, 'AVAILABLE_WITH_LIMITS');
    assert.equal(probeList.reasonCode, 'PACKAGE_VISIBILITY_LIMITED');

    const privRes = await provider.execute(
      { operationId: 'PACKAGE_FORCE_STOP_SELECTED', args: { packageName: 'com.example.a' } },
      { onAudit: (rec) => audits.push(rec) },
    );
    assert.equal(privRes.ok, false);
    assert.equal(privRes.errorCode, 'OPERATION_NOT_SUPPORTED_FOR_MODE');

    const detailsRes = await provider.execute(
      { operationId: 'PACKAGE_GET_DETAILS', args: { packageName: 'com.example.a' } },
      { onAudit: (rec) => audits.push(rec) },
    );
    assert.equal(detailsRes.ok, true);
    assert.equal(detailsRes.evidenceType, 'OBSERVED_DEVICE');

    const tooBig = await provider.execute({ operationId: 'DEVICE_RESOURCE_SNAPSHOT' });
    assert.equal(tooBig.ok, false);
    assert.equal(tooBig.errorCode, 'OUTPUT_LIMIT_EXCEEDED');

    assert.equal(audits.length, 2);
    assert.equal(audits[0].outcome, 'UNSUPPORTED');
    assert.equal(audits[1].outcome, 'ALLOWED');
  });

  it('enforces Shizuku lifecycle, UID identity, root confirmation, high-risk opt-in, and logcat redaction', async () => {
    const stopped = createShizukuProvider(
      makeShizukuBridge({ installed: true, binderAlive: false, authorized: false, backendUid: null, apiVersion: 13, androidSdk: 35 }),
    );
    assert.equal((await stopped.probeCapability('PACKAGE_FORCE_STOP_SELECTED')).state, 'SERVICE_NOT_RUNNING');

    const unauth = createShizukuProvider(
      makeShizukuBridge({ installed: true, binderAlive: true, authorized: false, backendUid: 2000, apiVersion: 13, androidSdk: 35 }),
    );
    assert.equal((await unauth.probeCapability('PACKAGE_FORCE_STOP_SELECTED')).state, 'AUTHORIZATION_REQUIRED');

    const unknownUid = createShizukuProvider(
      makeShizukuBridge({ installed: true, binderAlive: true, authorized: true, backendUid: 10299, apiVersion: 13, androidSdk: 35 }),
    );
    assert.equal(
      (await unknownUid.execute({ operationId: 'PACKAGE_FORCE_STOP_SELECTED', args: { packageName: 'com.example.a' } })).errorCode,
      'SHIZUKU_UID_UNKNOWN',
    );

    const rootProvider = createShizukuProvider(
      makeShizukuBridge({ installed: true, binderAlive: true, authorized: true, backendUid: 0, apiVersion: 13, androidSdk: 35 }),
      'SHIZUKU_ROOT',
    );
    const unconfirmedRoot = await rootProvider.execute(
      { operationId: 'PACKAGE_FORCE_STOP_SELECTED', args: { packageName: 'com.example.a' } },
      { confirmationSatisfied: true, rootModeConfirmed: false },
    );
    assert.equal(unconfirmedRoot.errorCode, 'ROOT_MODE_CONFIRMATION_REQUIRED');

    const adbProvider = createShizukuProvider(
      makeShizukuBridge(
        { installed: true, binderAlive: true, authorized: true, backendUid: 2000, apiVersion: 13, androidSdk: 35 },
        {
          invokeRegisteredOperation: async () => [
            'I/App: token=supersecret123 email=user@example.com otp=445566',
          ],
        },
      ),
    );
    const noConsent = await adbProvider.execute(
      { operationId: 'PACKAGE_FORCE_STOP_SELECTED', args: { packageName: 'com.example.a' } },
      { confirmationSatisfied: false },
    );
    assert.equal(noConsent.errorCode, 'CONSENT_REQUIRED');

    const clearDisabled = await adbProvider.execute(
      { operationId: 'PACKAGE_CLEAR_DATA_SELECTED', args: { packageName: 'com.example.a' } },
      { confirmationSatisfied: true, highRiskEnabled: false },
    );
    assert.equal(clearDisabled.errorCode, 'HIGH_RISK_OPERATION_DISABLED');

    const logRes = await adbProvider.execute(
      { operationId: 'LOGCAT_READ_BOUNDED', args: { packageName: 'com.example.a', maxLines: 10 } },
      { confirmationSatisfied: true },
    );
    assert.equal(logRes.ok, true);
    const lines = logRes.data as string[];
    assert.equal(lines[0].includes('supersecret123'), false);
    assert.equal(lines[0].includes('user@example.com'), false);
    assert.equal(lines[0].includes('445566'), false);
  });
});

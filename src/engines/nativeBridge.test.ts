import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_BRIDGE_MESSAGE_BYTES,
  getActiveExecutionEngine,
  validateNativeBridgeMessage,
  invokeBrowserFallbackBridge,
} from '../core/nativeBridge';

const TRUSTED_ORIGIN = 'https://appassets.androidplatform.net';
const OPTS = {
  trustedOrigins: [TRUSTED_ORIGIN] as const,
  expectedSessionToken: 'sess_tok_bound_01',
};

describe('Phase 6 Native Android Bridge Security Contract', () => {
  it('truthfully reports BROWSER_ONLY engine and fail-closed fallback bridge', async () => {
    const status = getActiveExecutionEngine();
    assert.equal(status.activeEngine, 'BROWSER_ONLY');
    assert.equal(status.nativeHostAvailable, false);
    assert.deepEqual(status.grantedPermissions, []);
    assert.ok(status.unavailableReason && status.unavailableReason.length > 0);

    const res = await invokeBrowserFallbackBridge('SAF_PICK_FILE');
    assert.equal(res.ok, false);
    assert.equal(res.code, 'BRIDGE_UNAVAILABLE');
  });

  it('accepts valid allowlisted command from pinned origin with matching session token', () => {
    const raw = JSON.stringify({
      protocolVersion: 1,
      requestId: 'req_1',
      sessionToken: 'sess_tok_bound_01',
      origin: TRUSTED_ORIGIN,
      command: 'SAF_PICK_FILE',
      payload: { mimeType: 'application/vnd.android.package-archive' },
    });

    const out = validateNativeBridgeMessage(raw, TRUSTED_ORIGIN, OPTS);
    assert.equal(out.ok, true);
    if (out.ok) {
      assert.equal(out.request.command, 'SAF_PICK_FILE');
      assert.equal(out.request.origin, TRUSTED_ORIGIN);
    }
  });

  it('rejects untrusted origins, origin mismatches, and invalid/missing session tokens', () => {
    const base = {
      protocolVersion: 1,
      requestId: 'req_2',
      sessionToken: 'sess_tok_bound_01',
      origin: TRUSTED_ORIGIN,
      command: 'GET_CAPABILITY_SNAPSHOT',
    };

    const badCaller = validateNativeBridgeMessage(JSON.stringify(base), 'https://evil.example', OPTS);
    assert.equal(badCaller.ok, false);
    if (!badCaller.ok) assert.equal(badCaller.code, 'UNTRUSTED_ORIGIN');

    const badDeclared = validateNativeBridgeMessage(
      JSON.stringify({ ...base, origin: 'https://spoofed.example' }),
      TRUSTED_ORIGIN,
      OPTS,
    );
    assert.equal(badDeclared.ok, false);
    if (!badDeclared.ok) assert.equal(badDeclared.code, 'UNTRUSTED_ORIGIN');

    const badTok = validateNativeBridgeMessage(
      JSON.stringify({ ...base, sessionToken: 'wrong_tok' }),
      TRUSTED_ORIGIN,
      OPTS,
    );
    assert.equal(badTok.ok, false);
    if (!badTok.ok) assert.equal(badTok.code, 'INVALID_SESSION');
  });

  it('blocks shell execution, unknown commands, prototype pollution keys, malformed JSON, and oversized payloads', () => {
    for (const cmd of ['EXEC_SHELL', 'RUN_SU', 'FS_READ_ALL', 'INSTALL_SILENT']) {
      const res = validateNativeBridgeMessage(
        JSON.stringify({
          protocolVersion: 1,
          requestId: 'req_cmd',
          sessionToken: 'sess_tok_bound_01',
          origin: TRUSTED_ORIGIN,
          command: cmd,
        }),
        TRUSTED_ORIGIN,
        OPTS,
      );
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.code, 'COMMAND_NOT_ALLOWED');
    }

    const protoPollute = '{"protocolVersion":1,"requestId":"r","sessionToken":"sess_tok_bound_01","origin":"https://appassets.androidplatform.net","command":"SAF_PICK_FILE","payload":{"__proto__":{"polluted":true}}}';
    const protoRes = validateNativeBridgeMessage(protoPollute, TRUSTED_ORIGIN, OPTS);
    assert.equal(protoRes.ok, false);
    if (!protoRes.ok) assert.equal(protoRes.code, 'MALFORMED_MESSAGE');

    const badJson = validateNativeBridgeMessage('{broken', TRUSTED_ORIGIN, OPTS);
    assert.equal(badJson.ok, false);
    if (!badJson.ok) assert.equal(badJson.code, 'MALFORMED_MESSAGE');

    const oversized = JSON.stringify({
      protocolVersion: 1,
      requestId: 'r_big',
      sessionToken: 'sess_tok_bound_01',
      origin: TRUSTED_ORIGIN,
      command: 'SAF_PICK_FILE',
      payload: { pad: 'x'.repeat(MAX_BRIDGE_MESSAGE_BYTES + 100) },
    });
    const bigRes = validateNativeBridgeMessage(oversized, TRUSTED_ORIGIN, OPTS);
    assert.equal(bigRes.ok, false);
    if (!bigRes.ok) assert.equal(bigRes.code, 'PAYLOAD_TOO_LARGE');
  });
});

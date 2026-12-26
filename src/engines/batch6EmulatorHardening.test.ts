import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createEmulatorSessionManager,
  isOriginAllowed,
  verifyGatewayToken,
} from '../../server/emulator/gatewayCore';
import { createEmulatorGatewayServer } from '../../server/emulator/gatewayServer';

describe('Batch 6 — Live Emulator Security Hardening & Delivery Audit', () => {
  it('verifies Bearer tokens via fixed-length SHA-256 timingSafeEqual including mismatched lengths', () => {
    const token = 'a'.repeat(48);
    assert.equal(verifyGatewayToken(`Bearer ${token}`, token), true);
    assert.equal(verifyGatewayToken('Bearer short', token), false);
    assert.equal(verifyGatewayToken(`Bearer ${token}extra`, token), false);
    assert.equal(verifyGatewayToken(`Basic ${token}`, token), false);
    assert.equal(verifyGatewayToken(undefined, token), false);
  });

  it('rejects wildcard CORS origins in both helper and gateway server startup', () => {
    assert.equal(isOriginAllowed('https://evil.example', ['*']), false);
    assert.equal(isOriginAllowed('*', ['*']), false);
    assert.equal(isOriginAllowed('https://app.example.com', ['https://app.example.com']), true);
    assert.equal(isOriginAllowed('https://other.example.com', ['https://app.example.com']), false);

    assert.throws(
      () =>
        createEmulatorGatewayServer({
          pairingToken: 'x'.repeat(32),
          allowedOrigins: ['*'],
        }),
      /wildcard/i,
    );
  });

  it('enforces idle/lifetime session auto-shutdown and owner isolation', () => {
    let now = 1_000_000;
    const manager = createEmulatorSessionManager({
      maxSessions: 1,
      maxSessionMinutes: 15,
      clock: () => now,
    });
    const created = manager.createSession('owner-a', { projectId: 'proj_1' });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    // Different owner cannot inspect or stop session.
    const cross = manager.getSession(created.data.sessionId, 'owner-b');
    assert.equal(cross.ok, false);
    if (!cross.ok) assert.equal(cross.status, 403);

    // Quota blocks second active session.
    const second = manager.createSession('owner-a');
    assert.equal(second.ok, false);
    if (!second.ok) assert.equal(second.status, 429);

    // Advance clock past maxSessionMinutes; session auto-expires & frees quota.
    now += 16 * 60_000;
    const expired = manager.getSession(created.data.sessionId, 'owner-a');
    assert.equal(expired.ok, true);
    if (expired.ok) {
      assert.equal(expired.data.state, 'DISCONNECTED');
      assert.equal(expired.data.errorCode, 'SESSION_EXPIRED');
    }
    const replacement = manager.createSession('owner-a');
    assert.equal(replacement.ok, true);
  });

  it('keeps Docker Compose hardened (no Docker socket, non-root gateway, pids_limit, log rotation)', () => {
    const compose = readFileSync('server/emulator/docker-compose.yml', 'utf8');
    assert.equal(/docker\.sock/i.test(compose), false);
    assert.match(compose, /user:\s*"1000:1000"/);
    assert.match(compose, /read_only:\s*true/);
    assert.match(compose, /no-new-privileges:true/);
    assert.match(compose, /cap_drop:\s*\n\s*-\s*ALL/);
    assert.match(compose, /pids_limit:\s*128/);
    assert.match(compose, /max-size:\s*"10m"/);
    assert.match(compose, /max-file:\s*"3"/);
  });

  it('ships operator guide, truthful delivery report, and keeps emulator code free of browser token storage', () => {
    const guide = readFileSync('docs/LIVE_EMULATOR_OPERATOR_GUIDE.md', 'utf8');
    assert.match(guide, /Caddy Example/);
    assert.match(guide, /nginx Example/);
    assert.match(guide, /EMULATOR_HOST_NOT_CONNECTED/);

    const report = readFileSync('docs/implementation/REA_LIVE_EMULATOR_DELIVERY_REPORT.md', 'utf8');
    assert.match(report, /`NO-GO`/);
    assert.match(report, /Not Verified Here/);

    const files = [
      'src/features/emulator/emulatorContracts.ts',
      'src/features/emulator/emulatorSessionStore.ts',
      'src/features/emulator/emulatorGatewayClient.ts',
      'src/features/emulator/emulatorStreamTransport.ts',
      'src/features/emulator/emulatorLogcatTransport.ts',
      'src/features/emulator/emulatorInstallAndCapture.ts',
      'src/components/LiveEmulatorPanel.tsx',
      'src/components/EmulatorLogcatDrawer.tsx',
      'src/components/EmulatorInstallCaptureBar.tsx',
    ];
    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      assert.equal(/localStorage|sessionStorage/.test(codeOnly), false, `Found forbidden browser storage in ${file}`);
    }
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXECUTION_SESSION_STATES,
  type ExecutionSessionState,
} from '../executionContracts';
import { createLocalExecutionError } from '../executionErrorModel';
import {
  ALLOWED_LOCAL_EXECUTION_TRANSITIONS,
  canTransitionExecutionState,
  createLocalExecutionStoreForTesting,
  transitionExecutionState,
} from '../executionSessionStore';

describe('Local Execution Batch 3: Session Store & State Machine', () => {
  it('defines legal transitions for all 12 session states with no orphan states', () => {
    for (const state of EXECUTION_SESSION_STATES) {
      const next = ALLOWED_LOCAL_EXECUTION_TRANSITIONS[state];
      assert.ok(Array.isArray(next) && next.length > 0, `missing transitions for ${state}`);
      for (const target of next) {
        assert.ok(
          (EXECUTION_SESSION_STATES as ReadonlyArray<string>).includes(target),
          `unknown target ${target} from ${state}`,
        );
      }
    }
    assert.equal(canTransitionExecutionState('IDLE', 'PREFLIGHT'), true);
    assert.equal(canTransitionExecutionState('IDLE', 'RUNNING'), false);
    assert.equal(transitionExecutionState('PREFLIGHT', 'AWAITING_INSTALL_CONFIRMATION'), 'AWAITING_INSTALL_CONFIRMATION');
    assert.throws(() => transitionExecutionState('COMPLETED', 'OBSERVING'), /Invalid local execution session transition/);
  });

  it('walks the complete end-to-end session lifecycle and releases active resources on stop', () => {
    let clock = 1_000;
    const store = createLocalExecutionStoreForTesting({ now: () => clock });
    const started = store.startSession({
      sessionId: 'sess-1',
      projectId: 'proj-1',
      mode: 'SHIZUKU_ADB',
      targetApp: {
        packageName: 'com.example.target',
        label: 'Example Target',
        versionName: '1.0.0',
        versionCode: 1,
        signingCertSha256: 'abc',
        hasLauncherActivity: true,
      },
    });
    assert.equal(started.ok, true);
    assert.equal(store.hasActiveSession(), true);

    const sequence: ExecutionSessionState[] = [
      'AWAITING_INSTALL_CONFIRMATION',
      'INSTALLING',
      'INSTALLED',
      'LAUNCHING',
      'RUNNING',
      'OBSERVING',
      'PAUSED',
      'RUNNING',
    ];
    for (const s of sequence) {
      clock += 100;
      const res = store.transitionTo(s);
      assert.equal(res.ok, true, `failed transition to ${s}`);
    }

    assert.equal(store.setScreenCaptureActive(true).ok, true);
    // Reject second concurrent capture session
    const dupCap = store.setScreenCaptureActive(true);
    assert.equal(dupCap.ok, false);
    if (!dupCap.ok) assert.equal(dupCap.error.code, 'SESSION_CONFLICT');

    assert.equal(store.setAccessibilityActive(true).ok, true);
    store.recordFrameMetadata({ widthPx: 1080, heightPx: 2400, byteSize: 42_000, evidenceType: 'OBSERVED_DEVICE' });
    assert.equal(store.getSnapshot().frameMeta.length, 1);

    // Moving to STOPPING automatically releases capture, accessibility, and frame buffer metadata
    assert.equal(store.transitionTo('STOPPING').ok, true);
    const snapStopping = store.getSnapshot();
    assert.equal(snapStopping.session?.screenCaptureActive, false);
    assert.equal(snapStopping.session?.accessibilityActive, false);
    assert.equal(snapStopping.frameMeta.length, 0);

    assert.equal(store.transitionTo('COMPLETED').ok, true);
    assert.equal(store.hasActiveSession(), false);
    assert.ok(store.getSnapshot().session?.endedAtMs !== null);
  });

  it('rejects concurrent active sessions, invalid package names, and illegal transitions', () => {
    const store = createLocalExecutionStoreForTesting();
    const badPkg = store.startSession({
      sessionId: 'sess-bad',
      targetApp: {
        packageName: 'bad;cmd',
        label: 'Bad',
        versionName: null,
        versionCode: null,
        signingCertSha256: null,
        hasLauncherActivity: false,
      },
    });
    assert.equal(badPkg.ok, false);
    if (!badPkg.ok) assert.equal(badPkg.error.code, 'INVALID_PACKAGE_NAME');

    assert.equal(store.startSession({ sessionId: 'sess-a' }).ok, true);
    const conflict = store.startSession({ sessionId: 'sess-b' });
    assert.equal(conflict.ok, false);
    if (!conflict.ok) assert.equal(conflict.error.code, 'SESSION_CONFLICT');

    const illegal = store.transitionTo('OBSERVING');
    assert.equal(illegal.ok, false);
    if (!illegal.ok) assert.equal(illegal.error.code, 'INVALID_STATE_TRANSITION');
  });

  it('enforces bounded buffer caps with exact drop accounting and deduplicates evidence refs', () => {
    const store = createLocalExecutionStoreForTesting({
      maxLogs: 3,
      maxTimeline: 3,
      maxEvidenceRefs: 2,
      maxFrameMeta: 2,
    });
    store.startSession({ sessionId: 'sess-cap' });
    store.transitionTo('INSTALLED');
    store.transitionTo('LAUNCHING');
    store.transitionTo('OBSERVING');
    store.setScreenCaptureActive(true);

    for (let i = 1; i <= 5; i++) {
      store.appendLog({ level: 'I', tag: 'TEST', message: `log-${i}\n\u0007`, evidenceType: 'OBSERVED_DEVICE' });
      store.recordFrameMetadata({ widthPx: 720, heightPx: 1280, byteSize: 1000 * i, evidenceType: 'OBSERVED_DEVICE' });
    }
    store.addEvidenceRef('ev-1');
    store.addEvidenceRef('ev-1'); // duplicate ignored
    store.addEvidenceRef('ev-2');
    store.addEvidenceRef('ev-3');

    const snap = store.getSnapshot();
    assert.equal(snap.logs.length, 3);
    assert.equal(snap.bufferStats.droppedLogs, 2);
    assert.equal(snap.logs[0].message, 'log-3');
    assert.equal(snap.timeline.length, 3);
    assert.ok(snap.bufferStats.droppedTimeline >= 2);
    assert.equal(snap.evidenceRefs.length, 2);
    assert.deepEqual([...snap.evidenceRefs], ['ev-2', 'ev-3']);
    assert.equal(snap.bufferStats.droppedEvidenceRefs, 1);
    assert.equal(snap.frameMeta.length, 2);
    assert.equal(snap.bufferStats.droppedFrameMeta, 3);
  });

  it('supports frozen snapshots for useSyncExternalStore, cancellation, TTL expiry, and clearSession', () => {
    let clock = 10_000;
    const store = createLocalExecutionStoreForTesting({ sessionTtlMs: 5_000, now: () => clock });
    const initialSnap = store.getSnapshot();
    assert.equal(store.getSnapshot(), initialSnap);
    assert.equal(Object.isFrozen(initialSnap), true);

    let notifications = 0;
    const unsub = store.subscribe(() => {
      notifications += 1;
    });

    store.startSession({ sessionId: 'sess-ttl' });
    store.setScreenCaptureActive(true);
    store.requestCancel();
    assert.equal(store.getSnapshot().cancelRequested, true);
    assert.equal(store.expireIfStale(14_999), false);

    clock = 15_000;
    assert.equal(store.expireIfStale(), true);
    assert.equal(store.getSnapshot().session?.state, 'FAILED');
    assert.equal(store.getSnapshot().session?.screenCaptureActive, false);
    assert.equal(store.getSnapshot().lastError?.code, 'OPERATION_TIMED_OUT');
    assert.ok(notifications >= 4);

    // Unsubscribe stops notifications
    const beforeClear = notifications;
    unsub();
    store.clearSession();
    assert.equal(notifications, beforeClear);
    assert.equal(store.getSnapshot().session, null);
    assert.equal(store.getSnapshot().bufferStats.logs, 0);

    // Error state preserves error message
    store.startSession({ sessionId: 'sess-err' });
    const err = createLocalExecutionError('SHIZUKU_BINDER_DEAD', { timestampMs: clock });
    store.transitionTo('FAILED', { error: err });
    assert.equal(store.getSnapshot().session?.errorCode, 'SHIZUKU_BINDER_DEAD');
  });
});

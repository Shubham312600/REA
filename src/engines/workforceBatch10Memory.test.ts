import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  LAYERED_MEMORY_CLASSES,
  LayeredMemoryManager,
} from '../../server/multiAgent/index.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { MultiAgentOrchestrator } from '../../server/multiAgent/orchestrator.ts';
import { createMultiAgentRouter } from '../../server/multiAgent/router.ts';

describe('Batch 10 — Autonomous Layered Project Memory & Hygiene', () => {
  it('supports all 5 memory classes, redacts secrets, and deduplicates identical entries', () => {
    const mgr = new LayeredMemoryManager();
    assert.deepEqual(LAYERED_MEMORY_CLASSES, [
      'project',
      'technical',
      'task',
      'failure',
      'operational',
    ]);

    const first = mgr.proposeMemory({
      ownerId: 'owner-1',
      projectId: 'proj-a',
      memoryClass: 'technical',
      key: 'api.auth.mode',
      title: 'Auth cookie mode',
      content: 'Use SameSite=None with secret token=AIzaSyDummyKeyForMemoryRedaction99',
      structuredData: { apiKey: 'AIzaSyDummyKeyForMemoryRedaction99', mode: 'cookie' },
      linkedPaths: ['./server/auth/session.ts'],
      authorId: 'backend',
      repoRevision: 'rev_1',
    });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.result.deduplicated, false);
    assert.equal(first.result.memory.verificationStatus, 'proposed');
    assert.equal(
      first.result.memory.content.includes('AIzaSyDummyKeyForMemoryRedaction99'),
      false,
    );
    assert.equal(first.result.memory.structuredData['apiKey'], '[REDACTED]');

    // Exact same content deduplicates cleanly
    const dup = mgr.proposeMemory({
      ownerId: 'owner-1',
      projectId: 'proj-a',
      memoryClass: 'technical',
      key: 'api.auth.mode',
      title: 'Auth cookie mode',
      content: 'Use SameSite=None with secret token=AIzaSyDummyKeyForMemoryRedaction99',
      structuredData: { apiKey: 'AIzaSyDummyKeyForMemoryRedaction99', mode: 'cookie' },
      sourceEvidenceIds: ['ev_1'],
      authorId: 'backend',
    });
    assert.equal(dup.ok, true);
    if (!dup.ok) return;
    assert.equal(dup.result.deduplicated, true);
    assert.equal(dup.result.memory.memoryId, first.result.memory.memoryId);
    assert.deepEqual(dup.result.memory.sourceEvidenceIds, ['ev_1']);
  });

  it('enforces evidence-gated confirmation and detects/reconciles conflicting memories', () => {
    const mgr = new LayeredMemoryManager();
    const a = mgr.proposeMemory({
      ownerId: 'owner-1',
      projectId: 'proj-a',
      memoryClass: 'technical',
      key: 'db.engine',
      title: 'DB engine v1',
      content: 'Uses PostgreSQL 15',
      authorId: 'backend',
    });
    assert.equal(a.ok, true);
    if (!a.ok) return;

    // Cannot confirm technical fact without evidence
    const denied = mgr.confirmMemory({
      ownerId: 'owner-1',
      memoryId: a.result.memory.memoryId,
      validatorId: 'reviewer',
    });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.code, 'EVIDENCE_REQUIRED');

    // Conflicting value on same class+key marks BOTH as disputed
    const b = mgr.proposeMemory({
      ownerId: 'owner-1',
      projectId: 'proj-a',
      memoryClass: 'technical',
      key: 'db.engine',
      title: 'DB engine v2',
      content: 'Uses PostgreSQL 16',
      sourceEvidenceIds: ['ev_pg16'],
      authorId: 'database',
    });
    assert.equal(b.ok, true);
    if (!b.ok) return;
    assert.equal(b.result.conflictDetected, true);
    assert.equal(b.result.memory.verificationStatus, 'disputed');
    assert.deepEqual(b.result.disputedMemoryIds, [a.result.memory.memoryId]);
    assert.equal(mgr.getMemory('owner-1', a.result.memory.memoryId)?.verificationStatus, 'disputed');

    // Confirming winner with evidence archives the conflicting record and links supersededById
    const confirmed = mgr.confirmMemory({
      ownerId: 'owner-1',
      memoryId: b.result.memory.memoryId,
      validatorId: 'reviewer',
      evidenceIds: ['ev_pg16'],
      supersedeDisputed: true,
    });
    assert.equal(confirmed.ok, true);
    if (!confirmed.ok) return;
    assert.equal(confirmed.memory.verificationStatus, 'confirmed');
    assert.deepEqual(confirmed.archivedConflictIds, [a.result.memory.memoryId]);
    const oldRec = mgr.getMemory('owner-1', a.result.memory.memoryId);
    assert.equal(oldRec?.verificationStatus, 'archived');
    assert.equal(oldRec?.supersededById, b.result.memory.memoryId);
  });

  it('marks memories stale on path/revision changes and enforces bounded retrieval & cross-project isolation', () => {
    const mgr = new LayeredMemoryManager();
    const m1 = mgr.proposeMemory({
      ownerId: 'owner-1',
      projectId: 'proj-a',
      memoryClass: 'technical',
      key: 'bridge.shizuku',
      title: 'Shizuku bridge API',
      content: 'Exposes 8 lifecycle methods on ReaShizukuPlugin.',
      linkedPaths: ['android/plugins/ReaShizukuPlugin.kt'],
      sourceEvidenceIds: ['ev_1'],
      validatorId: 'reviewer',
      repoRevision: 'rev_10',
      authorId: 'android',
    });
    assert.equal(m1.ok, true);

    mgr.proposeMemory({
      ownerId: 'owner-1',
      projectId: 'proj-a',
      memoryClass: 'project',
      key: 'stack.summary',
      title: 'Core stack',
      content: 'React 19, Vite 6, Express 5, Capacitor 9.1.1',
      repoRevision: 'rev_10',
      authorId: 'lead',
    });

    // Different project & different owner must remain isolated
    mgr.proposeMemory({
      ownerId: 'owner-1',
      projectId: 'proj-b',
      memoryClass: 'project',
      key: 'secret.other.proj',
      title: 'Other project fact',
      content: 'Must not leak into proj-a retrieval.',
      authorId: 'lead',
    });
    mgr.proposeMemory({
      ownerId: 'owner-2',
      projectId: 'proj-a',
      memoryClass: 'project',
      key: 'other.owner.fact',
      title: 'Other owner fact',
      content: 'Must not leak into owner-1 retrieval.',
      authorId: 'lead',
    });

    const inv = mgr.invalidateForChange({
      ownerId: 'owner-1',
      projectId: 'proj-a',
      changedPaths: ['./android/plugins/ReaShizukuPlugin.kt'],
      newRevision: 'rev_11',
    });
    assert.equal(inv.count, 1);

    const bounded = mgr.retrieveBounded({
      ownerId: 'owner-1',
      projectId: 'proj-a',
      maxItems: 10,
      maxChars: 1000,
    });
    assert.equal(bounded.items.length, 2);
    assert.equal(bounded.staleCount, 1);
    assert.equal(bounded.items.some((i) => i.key === 'secret.other.proj'), false);
    assert.equal(bounded.items.some((i) => i.key === 'other.owner.fact'), false);
    assert.ok(bounded.formattedBlock.includes('STALE'));

    // Hygiene archives expired and retention-aged stale entries; project delete isolates scope
    const baseMs = Date.parse('2026-06-01T00:00:00.000Z');
    mgr.proposeMemory({
      ownerId: 'owner-1',
      projectId: 'proj-a',
      memoryClass: 'task',
      key: 'temp.note',
      title: 'Expired note',
      content: 'Already expired.',
      expiresAt: new Date(baseMs - 1000).toISOString(),
      authorId: 'developer',
      nowIso: new Date(baseMs - 2000).toISOString(),
    });
    const hygiene = mgr.runHygiene({
      ownerId: 'owner-1',
      projectId: 'proj-a',
      retentionMs: 60_000,
      nowMs: baseMs,
    });
    assert.equal(hygiene.archivedExpired, 1);

    const deleted = mgr.deleteProjectMemories('owner-1', 'proj-a');
    assert.equal(deleted >= 3, true);
    assert.equal(mgr.retrieveBounded({ ownerId: 'owner-1', projectId: 'proj-b' }).items.length, 1);
    assert.equal(mgr.retrieveBounded({ ownerId: 'owner-2', projectId: 'proj-a' }).items.length, 1);
  });

  it('exposes Batch 10 layered memory routes on MultiAgentRouter', () => {
    const orchestrator = new MultiAgentOrchestrator({ store: new InMemoryMultiAgentStore() });
    const router = createMultiAgentRouter({
      orchestrator,
      resolveCaller: () => ({ ownerId: 'owner-1', userId: 'u1', authSource: 'session_bearer' }),
      isTrustedOrigin: () => true,
    });
    const routes = router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route!.methods)[0]?.toUpperCase()} ${layer.route!.path}`);

    assert.ok(routes.includes('GET /workforce/memory'));
    assert.ok(routes.includes('POST /workforce/memory'));
    assert.ok(routes.includes('POST /workforce/memory/:memoryId/confirm'));
    assert.ok(routes.includes('POST /workforce/memory/invalidate'));
    assert.ok(routes.includes('POST /workforce/memory/hygiene'));
    assert.ok(routes.includes('DELETE /workforce/memory/project/:projectId'));
  });
});

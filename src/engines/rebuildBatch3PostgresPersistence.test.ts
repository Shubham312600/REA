import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  createPostgresApkRebuildRepository,
  createSharedRebuildRepository,
  type SqlPoolLike,
  type SqlQueryResult,
} from '../../server/multiAgent/rebuildRepository.ts';
import { createSharedApkRebuildService } from '../../server/multiAgent/sharedApkRebuildService.ts';
import { EXPECTED_REBUILD_TABLES, runDryRunReport } from '../../scripts/verify-live-workforce.mjs';

const SAMPLE_SRC_HASH = 'a'.repeat(64);
const SAMPLE_OUT_HASH = 'b'.repeat(64);
const SAMPLE_CERT_HASH = 'c'.repeat(64);

function createFakePostgresPool() {
  const jobs = new Map<string, Record<string, unknown>>();
  const idempotency = new Map<string, string>();
  const attempts = new Map<string, Record<string, unknown>>();
  const stageEvents = new Map<string, Record<string, unknown>>();
  const outbox = new Map<string, Record<string, unknown>>();
  const artifacts = new Map<string, Record<string, unknown>>();
  const auditEvents: Record<string, unknown>[] = [];
  const log: string[] = [];
  let failNextInsert = false;

  // Snapshot for ROLLBACK
  let snapshot: {
    jobs: Map<string, Record<string, unknown>>;
    idempotency: Map<string, string>;
    attempts: Map<string, Record<string, unknown>>;
    stageEvents: Map<string, Record<string, unknown>>;
    outbox: Map<string, Record<string, unknown>>;
    artifacts: Map<string, Record<string, unknown>>;
    auditEvents: Record<string, unknown>[];
  } | null = null;

  const cloneMap = <T>(m: Map<string, T>) => new Map(Array.from(m.entries()).map(([k, v]) => [k, structuredClone(v)]));

  const pool: SqlPoolLike = {
    async query(sql: string, values: unknown[] = []): Promise<SqlQueryResult> {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      log.push(normalized.slice(0, 48));

      if (normalized === 'BEGIN') {
        snapshot = {
          jobs: cloneMap(jobs),
          idempotency: cloneMap(idempotency),
          attempts: cloneMap(attempts),
          stageEvents: cloneMap(stageEvents),
          outbox: cloneMap(outbox),
          artifacts: cloneMap(artifacts),
          auditEvents: structuredClone(auditEvents),
        };
        return { rows: [], rowCount: 0 };
      }
      if (normalized === 'COMMIT') {
        snapshot = null;
        return { rows: [], rowCount: 0 };
      }
      if (normalized === 'ROLLBACK') {
        if (snapshot) {
          jobs.clear(); for (const [k, v] of snapshot.jobs) jobs.set(k, v);
          idempotency.clear(); for (const [k, v] of snapshot.idempotency) idempotency.set(k, v);
          attempts.clear(); for (const [k, v] of snapshot.attempts) attempts.set(k, v);
          stageEvents.clear(); for (const [k, v] of snapshot.stageEvents) stageEvents.set(k, v);
          outbox.clear(); for (const [k, v] of snapshot.outbox) outbox.set(k, v);
          artifacts.clear(); for (const [k, v] of snapshot.artifacts) artifacts.set(k, v);
          auditEvents.length = 0; auditEvents.push(...snapshot.auditEvents);
          snapshot = null;
        }
        return { rows: [], rowCount: 0 };
      }

      if (normalized.startsWith('SELECT * FROM apk_rebuild_jobs')) {
        return { rows: Array.from(jobs.values()).map((r) => structuredClone(r)) };
      }
      if (normalized.startsWith('SELECT * FROM apk_rebuild_attempts')) {
        return { rows: Array.from(attempts.values()).map((r) => structuredClone(r)) };
      }
      if (normalized.startsWith('SELECT * FROM apk_rebuild_stage_events')) {
        return { rows: Array.from(stageEvents.values()).map((r) => structuredClone(r)) };
      }
      if (normalized.startsWith('SELECT * FROM apk_rebuild_dispatch_outbox')) {
        const nowMs = Number(values[0] ?? 0);
        const rows = Array.from(outbox.values()).filter(
          (r) => r['status'] === 'pending' && Number(r['next_attempt_at_ms']) <= nowMs,
        );
        return { rows: rows.map((r) => structuredClone(r)) };
      }

      if (normalized.startsWith('INSERT INTO apk_rebuild_jobs')) {
        if (failNextInsert) {
          failNextInsert = false;
          throw Object.assign(new Error('Simulated DB write error'), { code: '23514' });
        }
        const buildId = String(values[0]);
        jobs.set(buildId, {
          build_id: buildId,
          owner_id: values[1],
          project_id: values[2],
          idempotency_key: values[3],
          initiated_by: values[4],
          mode: values[5],
          target_format: values[6],
          source_apk_sha256: values[7],
          signing_profile_id: values[8],
          revision_ids_json: values[9],
          has_resource_edits: values[10],
          has_manifest_edits: values[11],
          has_smali_edits: values[12],
          overlay_artifact_id: values[13],
          edits_json: values[14],
          transformations_json: values[15],
          allow_unsigned_output: values[16],
          split_entries_json: values[17],
          smali_dir_relative_path: values[18],
          status: values[19],
          worker_job_id: values[20],
          retry_count: values[21],
          max_retries: values[22],
          planned_steps_json: values[23],
          output_artifact_json: values[24],
          error_code: values[25],
          error_message: values[26],
          correlation_id: values[27],
          dispatch_outbox_status: values[28],
          dispatch_attempts: values[29],
          last_dispatch_error: values[30],
          attempt_number: values[31],
          last_event_seq: values[32],
          seen_event_ids_json: values[33],
          last_heartbeat_at_ms: values[34],
          release_decision: 'NO-GO',
          row_version: values[35],
          created_at_ms: values[36],
          updated_at_ms: values[37],
        });
        return { rows: [], rowCount: 1 };
      }

      if (normalized.startsWith('UPDATE apk_rebuild_jobs')) {
        const buildId = String(values[0]);
        const ownerId = String(values[18]);
        const expectedVersion = Number(values[19]);
        const existing = jobs.get(buildId);
        if (!existing || existing['owner_id'] !== ownerId || Number(existing['row_version']) !== expectedVersion) {
          return { rows: [], rowCount: 0 };
        }
        Object.assign(existing, {
          status: values[1],
          worker_job_id: values[2],
          retry_count: values[3],
          max_retries: values[4],
          output_artifact_json: values[5],
          error_code: values[6],
          error_message: values[7],
          correlation_id: values[8],
          dispatch_outbox_status: values[9],
          dispatch_attempts: values[10],
          last_dispatch_error: values[11],
          attempt_number: values[12],
          last_event_seq: values[13],
          seen_event_ids_json: values[14],
          last_heartbeat_at_ms: values[15],
          row_version: values[16],
          updated_at_ms: values[17],
        });
        return { rows: [], rowCount: 1 };
      }

      if (normalized.startsWith('INSERT INTO apk_rebuild_idempotency')) {
        const key = `${values[0]}::${values[1]}::${values[2]}`;
        if (idempotency.has(key)) {
          throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
        }
        idempotency.set(key, String(values[3]));
        return { rows: [], rowCount: 1 };
      }

      if (normalized.startsWith('INSERT INTO apk_rebuild_attempts')) {
        const key = `${values[0]}::${values[1]}`;
        attempts.set(key, {
          build_id: values[0],
          attempt_number: values[1],
          worker_job_id: values[2],
          status: values[3],
          started_at_ms: values[4],
          finished_at_ms: values[5],
          error_code: values[6],
          error_message: values[7],
        });
        return { rows: [], rowCount: 1 };
      }

      if (normalized.startsWith('INSERT INTO apk_rebuild_stage_events')) {
        const key = `${values[0]}::${values[1]}`;
        if (!stageEvents.has(key)) {
          stageEvents.set(key, {
            build_id: values[0],
            event_id: values[1],
            sequence: values[2],
            stage: values[3],
            status: values[4],
            output_sha256_hex: values[5],
            detail: values[6],
            recorded_at_ms: values[7],
          });
        }
        return { rows: [], rowCount: 1 };
      }

      if (normalized.startsWith('INSERT INTO apk_rebuild_dispatch_outbox')) {
        outbox.set(String(values[0]), {
          outbox_id: values[0],
          build_id: values[1],
          owner_id: values[2],
          action: values[3],
          status: values[4],
          attempts: values[5],
          next_attempt_at_ms: values[6],
          last_error: values[7],
          updated_at_ms: values[8],
        });
        return { rows: [], rowCount: 1 };
      }

      if (normalized.startsWith('INSERT INTO apk_rebuild_artifacts')) {
        artifacts.set(String(values[0]), { artifact_id: values[0], build_id: values[1] });
        return { rows: [], rowCount: 1 };
      }

      if (normalized.startsWith('INSERT INTO apk_rebuild_audit_events')) {
        auditEvents.push({ audit_id: values[0], build_id: values[1], event_type: values[3] });
        return { rows: [], rowCount: 1 };
      }

      return { rows: [], rowCount: 0 };
    },
  };

  return {
    pool,
    jobs,
    idempotency,
    attempts,
    stageEvents,
    outbox,
    artifacts,
    auditEvents,
    log,
    triggerNextInsertFailure: () => {
      failNextInsert = true;
    },
  };
}

describe('Rebuild Batch 3 — Durable PostgreSQL Shared Job Persistence', () => {
  it('ships ordered migration 018 with all 7 tables, NO-GO constraint, and zero DATABASE_URL', () => {
    const report = runDryRunReport();
    assert.equal(report.ok, true);
    assert.equal(report.latestMigration, '019_apk_rebuild_job_payloads.sql');
    const sql = fs.readFileSync('server/multiAgent/store/migrations/018_apk_rebuild_jobs.sql', 'utf8');
    const sql019 = fs.readFileSync('server/multiAgent/store/migrations/019_apk_rebuild_job_payloads.sql', 'utf8');
    for (const table of EXPECTED_REBUILD_TABLES) {
      assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `Missing table ${table}`);
    }
    assert.match(sql, /CHECK \(release_decision = 'NO-GO'\)/);
    assert.doesNotMatch(sql, /DATABASE_URL/);
    assert.doesNotMatch(sql019, /DATABASE_URL/);
    const repoSrc = fs.readFileSync('server/multiAgent/rebuildRepository.ts', 'utf8');
    assert.doesNotMatch(repoSrc, /DATABASE_URL/);
  });

  it('refuses silent tmpdir fallback in production when SQL_* variables are missing', () => {
    assert.throws(
      () => createSharedRebuildRepository({ NODE_ENV: 'production' }),
      /Refusing silent fallback/,
    );
    assert.equal(
      createSharedRebuildRepository({ NODE_ENV: 'production', REA_ALLOW_MEMORY_STORE: 'true' }),
      null,
    );
  });

  it('persists atomically across simulated restart without writing tmpdir JSON', async () => {
    const fake = createFakePostgresPool();
    const repo1 = createPostgresApkRebuildRepository(fake.pool);
    const unusedTmpFile = path.join(os.tmpdir(), `rea-should-not-exist-${Date.now()}.json`);

    const svc1 = createSharedApkRebuildService({
      repository: repo1,
      stateFilePath: unusedTmpFile,
      clock: () => 1_700_000_100_000,
    });
    assert.equal(svc1.getStorageBackend(), 'postgres');
    assert.equal(svc1.isDurable(), true);

    const started = await svc1.startApkRebuild(
      {
        projectId: 'proj-pg',
        sourceApkSha256: SAMPLE_SRC_HASH,
        idempotencyKey: 'idem_pg_001',
        initiatedBy: 'chat_ai',
      },
      'tenant_alice',
    );
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const id = started.data.build.buildId;

    assert.equal(svc1.recordApkRebuildProgress(id, 'tenant_alice', { status: 'RUNNING' }).ok, true);
    assert.equal(
      svc1.recordApkRebuildProgress(id, 'tenant_alice', {
        status: 'READY',
        outputArtifact: {
          artifactId: 'art_pg_001',
          fileName: 'signed.apk',
          sha256Hex: SAMPLE_OUT_HASH,
          byteSize: 2048,
          signerCertSha256: SAMPLE_CERT_HASH,
          schemesVerified: ['v2', 'v3'],
          zipAligned: true,
          aligned16Kb: true,
        },
      }).ok,
      true,
    );
    await svc1.flushPersistence();

    assert.equal(fs.existsSync(unusedTmpFile), false, 'Must NOT write tmpdir JSON when Postgres repository is active');
    assert.equal(fake.jobs.size, 1);
    assert.equal(fake.artifacts.size, 1);
    assert.equal(fake.auditEvents.length >= 1, true);
    assert.equal(svc1.getLastPersistenceError(), null);

    // Simulate replica / server restart hydrating from Postgres
    const repo2 = createPostgresApkRebuildRepository(fake.pool);
    const svc2 = createSharedApkRebuildService({ repository: repo2 });
    const hydrated = await svc2.hydrateFromRepository();
    assert.equal(hydrated.backend, 'postgres');
    assert.equal(hydrated.loaded, 1);

    const fetched = svc2.getApkRebuildStatus(id, 'tenant_alice');
    assert.equal(fetched.ok, true);
    if (fetched.ok) {
      assert.equal(fetched.data.status, 'READY');
      assert.equal(fetched.data.outputArtifact?.artifactId, 'art_pg_001');
      assert.equal(fetched.data.releaseDecision, 'NO-GO');
    }

    // Duplicate idempotency request across restarted replica deduplicates
    const replay = await svc2.startApkRebuild(
      {
        projectId: 'proj-pg',
        sourceApkSha256: SAMPLE_SRC_HASH,
        idempotencyKey: 'idem_pg_001',
        initiatedBy: 'team_ai',
      },
      'tenant_alice',
    );
    assert.equal(replay.ok, true);
    if (replay.ok) {
      assert.equal(replay.data.deduplicated, true);
      assert.equal(replay.data.build.buildId, id);
    }
  });

  it('enforces optimistic concurrency conflicts, unique idempotency constraint, and rollback on failure', async () => {
    const fake = createFakePostgresPool();
    const repoA = createPostgresApkRebuildRepository(fake.pool);
    const repoB = createPostgresApkRebuildRepository(fake.pool);

    const svc = createSharedApkRebuildService({ repository: repoA, clock: () => 1_700_000_200_000 });
    const created = await svc.startApkRebuild(
      {
        projectId: 'proj-race',
        sourceApkSha256: SAMPLE_SRC_HASH,
        idempotencyKey: 'idem_race_1',
        initiatedBy: 'ui',
      },
      'tenant_alice',
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    await svc.flushPersistence();

    // Replica B loads row_version 1
    await repoB.loadAll();

    // Replica A advances row_version 1 -> 2
    const updateA = await repoA.saveRecord({ ...created.data.build, status: 'RUNNING', updatedAtEpochMs: 1_700_000_201_000 });
    assert.equal(updateA.ok, true);

    // Replica B tries stale update with row_version 1 -> conflict!
    const updateB = await repoB.saveRecord({ ...created.data.build, status: 'FAILED', updatedAtEpochMs: 1_700_000_202_000 });
    assert.equal(updateB.ok, false);
    if (!updateB.ok) assert.equal(updateB.code, 'CONCURRENCY_CONFLICT');

    // Duplicate idempotency key from a different build_id fails with DUPLICATE_IDEMPOTENCY
    const dup = await repoA.saveRecord({
      ...created.data.build,
      buildId: 'bld_duplicate_id',
    });
    assert.equal(dup.ok, false);
    if (!dup.ok) assert.equal(dup.code, 'DUPLICATE_IDEMPOTENCY');

    // Trigger transaction failure and confirm ROLLBACK leaves jobs unchanged
    const countBefore = fake.jobs.size;
    fake.triggerNextInsertFailure();
    await assert.rejects(() =>
      repoA.saveRecord({
        ...created.data.build,
        buildId: 'bld_rollback_test',
        idempotencyKey: 'idem_rollback_test',
      }),
    );
    assert.equal(fake.jobs.size, countBefore);
    assert.ok(fake.log.includes('ROLLBACK'));
  });
});

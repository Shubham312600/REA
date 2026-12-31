/**
 * Durable PostgreSQL Repository for Shared APK Rebuild Jobs (Batch 3).
 *
 * Uses the repository's SQL_* PostgreSQL convention exclusively
 * with transactional writes, tenant-scoped unique idempotency constraints,
 * optimistic row_version concurrency checks, and explicit non-durable opt-in
 * only when SQL_* is unconfigured and durable storage is not required.
 */

import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { isSqlConfigured, resolvePgSslConfig } from '../../src/db/index.ts';
import { getMissingSqlEnvVars, isDurableStoreRequired } from '../../src/db/migrations.ts';
import type {
  SharedApkRebuildRecord,
  SharedRebuildAttemptRecord,
  SharedRebuildCheckpoint,
  SharedRebuildOutputArtifact,
} from './sharedApkRebuildService.ts';

const { Pool } = pg;

export interface SqlQueryResult {
  rows: Array<Record<string, unknown>>;
  rowCount?: number | null;
}

export interface SqlQueryClient {
  query: (text: string, values?: unknown[]) => Promise<SqlQueryResult>;
}

export interface SqlPoolLike extends SqlQueryClient {
  connect?: () => Promise<SqlQueryClient & { release: () => void }>;
  end?: () => Promise<void>;
}

export interface RebuildAuditEventInput {
  eventType: string;
  detail: string;
  createdAtEpochMs?: number;
}

export interface OutboxEntryRecord {
  outboxId: string;
  buildId: string;
  ownerId: string;
  action: 'submit' | 'cancel' | 'retry';
  status: 'pending' | 'dispatching' | 'dispatched' | 'failed';
  attempts: number;
  nextAttemptAtEpochMs: number;
  lastError: string | null;
  updatedAtEpochMs: number;
}

export interface SharedApkRebuildRepository {
  getStorageMode: () => 'postgres';
  loadAll: () => Promise<{
    records: SharedApkRebuildRecord[];
    versions: Map<string, number>;
  }>;
  saveRecord: (
    record: SharedApkRebuildRecord,
    options?: {
      expectedVersion?: number;
      auditEvent?: RebuildAuditEventInput;
      outboxAction?: 'submit' | 'cancel' | 'retry';
    },
  ) => Promise<{ ok: true; version: number } | { ok: false; code: 'CONCURRENCY_CONFLICT' | 'DUPLICATE_IDEMPOTENCY'; message: string }>;
  listDueOutboxEntries: (nowEpochMs: number, limit?: number) => Promise<OutboxEntryRecord[]>;
  close?: () => Promise<void>;
}

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
    } catch {
      return [];
    }
  }
  return [];
}

function asJsonValue<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

export function createPostgresApkRebuildRepository(pool: SqlPoolLike): SharedApkRebuildRepository {
  const rowVersions = new Map<string, number>();

  async function withTransaction<T>(fn: (client: SqlQueryClient) => Promise<T>): Promise<T> {
    const leased = pool.connect ? await pool.connect() : null;
    const client: SqlQueryClient = leased ?? pool;
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure so the original error propagates cleanly.
      }
      throw err;
    } finally {
      leased?.release();
    }
  }

  async function loadAll(): Promise<{
    records: SharedApkRebuildRecord[];
    versions: Map<string, number>;
  }> {
    const jobsRes = await pool.query(
      `SELECT * FROM apk_rebuild_jobs ORDER BY updated_at_ms DESC`,
    );
    const attemptsRes = await pool.query(
      `SELECT * FROM apk_rebuild_attempts ORDER BY build_id ASC, attempt_number ASC`,
    );
    const eventsRes = await pool.query(
      `SELECT * FROM apk_rebuild_stage_events ORDER BY build_id ASC, sequence ASC`,
    );

    const attemptsByBuild = new Map<string, SharedRebuildAttemptRecord[]>();
    for (const row of attemptsRes.rows) {
      const buildId = String(row['build_id'] ?? '');
      if (!buildId) continue;
      const list = attemptsByBuild.get(buildId) ?? [];
      list.push({
        attemptNumber: asNumber(row['attempt_number'], 1),
        workerJobId: typeof row['worker_job_id'] === 'string' ? row['worker_job_id'] : null,
        status: String(row['status'] ?? 'QUEUED') as SharedRebuildAttemptRecord['status'],
        startedAtEpochMs: asNumber(row['started_at_ms']),
        finishedAtEpochMs:
          row['finished_at_ms'] === null || row['finished_at_ms'] === undefined
            ? null
            : asNumber(row['finished_at_ms']),
        errorCode: typeof row['error_code'] === 'string' ? row['error_code'] : null,
        errorMessage: typeof row['error_message'] === 'string' ? row['error_message'] : null,
      });
      attemptsByBuild.set(buildId, list);
    }

    const checkpointsByBuild = new Map<string, SharedRebuildCheckpoint[]>();
    for (const row of eventsRes.rows) {
      const buildId = String(row['build_id'] ?? '');
      if (!buildId) continue;
      const list = checkpointsByBuild.get(buildId) ?? [];
      const st = String(row['status'] ?? 'ok');
      list.push({
        stage: String(row['stage'] ?? 'UNKNOWN'),
        status: st === 'failed' || st === 'skipped' ? st : 'ok',
        outputSha256Hex: typeof row['output_sha256_hex'] === 'string' ? row['output_sha256_hex'] : null,
        detail: String(row['detail'] ?? ''),
        recordedAtEpochMs: asNumber(row['recorded_at_ms']),
      });
      checkpointsByBuild.set(buildId, list);
    }

    const records: SharedApkRebuildRecord[] = [];
    rowVersions.clear();
    for (const row of jobsRes.rows) {
      const buildId = String(row['build_id'] ?? '');
      if (!buildId) continue;
      const version = asNumber(row['row_version'], 1);
      rowVersions.set(buildId, version);
      const outputArtifact = asJsonValue<SharedRebuildOutputArtifact | null>(
        row['output_artifact_json'],
        null,
      );
      records.push({
        buildId,
        ownerId: String(row['owner_id'] ?? ''),
        projectId: String(row['project_id'] ?? ''),
        idempotencyKey: String(row['idempotency_key'] ?? ''),
        initiatedBy: String(row['initiated_by'] ?? 'ui') as SharedApkRebuildRecord['initiatedBy'],
        mode: String(row['mode'] ?? 'clean') as SharedApkRebuildRecord['mode'],
        targetFormat: String(row['target_format'] ?? 'single_apk') as SharedApkRebuildRecord['targetFormat'],
        sourceApkSha256: String(row['source_apk_sha256'] ?? ''),
        signingProfileId: typeof row['signing_profile_id'] === 'string' ? row['signing_profile_id'] : null,
        revisionIds: asStringArray(row['revision_ids_json']),
        hasResourceEdits: Boolean(row['has_resource_edits']),
        hasManifestEdits: Boolean(row['has_manifest_edits']),
        hasSmaliEdits: Boolean(row['has_smali_edits']),
        overlayArtifactId:
          typeof row['overlay_artifact_id'] === 'string' ? row['overlay_artifact_id'] : null,
        edits: asJsonValue(row['edits_json'], []),
        transformations: asJsonValue(row['transformations_json'], []),
        allowUnsignedOutput: Boolean(row['allow_unsigned_output']),
        splitEntries: asJsonValue(row['split_entries_json'], []),
        smaliDirRelativePath:
          typeof row['smali_dir_relative_path'] === 'string'
            ? row['smali_dir_relative_path']
            : null,
        status: String(row['status'] ?? 'QUEUED') as SharedApkRebuildRecord['status'],
        workerJobId: typeof row['worker_job_id'] === 'string' ? row['worker_job_id'] : null,
        retryCount: asNumber(row['retry_count'], 0),
        maxRetries: asNumber(row['max_retries'], 2),
        plannedSteps: asJsonValue(row['planned_steps_json'], []),
        checkpoints: checkpointsByBuild.get(buildId) ?? [],
        outputArtifact,
        errorCode: typeof row['error_code'] === 'string' ? row['error_code'] : null,
        errorMessage: typeof row['error_message'] === 'string' ? row['error_message'] : null,
        recommendedRoles: {
          coordinator: 'lead',
          executor: 'developer',
          verifier: 'reviewer',
          tester: 'testing',
        },
        preservesCoreAgentTopology: true,
        releaseDecision: 'NO-GO',
        correlationId: typeof row['correlation_id'] === 'string' ? row['correlation_id'] : undefined,
        dispatchOutboxStatus: String(
          row['dispatch_outbox_status'] ?? 'pending',
        ) as SharedApkRebuildRecord['dispatchOutboxStatus'],
        dispatchAttempts: asNumber(row['dispatch_attempts'], 0),
        lastDispatchError:
          typeof row['last_dispatch_error'] === 'string' ? row['last_dispatch_error'] : null,
        attemptNumber: asNumber(row['attempt_number'], 1),
        attempts: attemptsByBuild.get(buildId) ?? [],
        lastEventSeq: asNumber(row['last_event_seq'], 0),
        seenEventIds: asStringArray(row['seen_event_ids_json']),
        lastHeartbeatAtEpochMs:
          row['last_heartbeat_at_ms'] === null || row['last_heartbeat_at_ms'] === undefined
            ? null
            : asNumber(row['last_heartbeat_at_ms']),
        createdAtEpochMs: asNumber(row['created_at_ms']),
        updatedAtEpochMs: asNumber(row['updated_at_ms']),
      });
    }

    return { records, versions: new Map(rowVersions) };
  }

  async function saveRecord(
    record: SharedApkRebuildRecord,
    options?: {
      expectedVersion?: number;
      auditEvent?: RebuildAuditEventInput;
      outboxAction?: 'submit' | 'cancel' | 'retry';
    },
  ): Promise<
    | { ok: true; version: number }
    | { ok: false; code: 'CONCURRENCY_CONFLICT' | 'DUPLICATE_IDEMPOTENCY'; message: string }
  > {
    const knownVersion = options?.expectedVersion ?? rowVersions.get(record.buildId);
    const nextVersion = knownVersion ? knownVersion + 1 : 1;

    try {
      const outcome = await withTransaction(async (client) => {
        if (knownVersion !== undefined) {
          const updateRes = await client.query(
            `UPDATE apk_rebuild_jobs
             SET status = $2,
                 worker_job_id = $3,
                 retry_count = $4,
                 max_retries = $5,
                 output_artifact_json = $6::jsonb,
                 error_code = $7,
                 error_message = $8,
                 correlation_id = $9,
                 dispatch_outbox_status = $10,
                 dispatch_attempts = $11,
                 last_dispatch_error = $12,
                 attempt_number = $13,
                 last_event_seq = $14,
                 seen_event_ids_json = $15::jsonb,
                 last_heartbeat_at_ms = $16,
                 row_version = $17,
                 updated_at_ms = $18
             WHERE build_id = $1 AND owner_id = $19 AND row_version = $20`,
            [
              record.buildId,
              record.status,
              record.workerJobId,
              record.retryCount,
              record.maxRetries,
              record.outputArtifact ? JSON.stringify(record.outputArtifact) : null,
              record.errorCode,
              record.errorMessage,
              record.correlationId ?? null,
              record.dispatchOutboxStatus ?? 'pending',
              record.dispatchAttempts ?? 0,
              record.lastDispatchError ?? null,
              record.attemptNumber ?? 1,
              record.lastEventSeq ?? 0,
              JSON.stringify(record.seenEventIds ?? []),
              record.lastHeartbeatAtEpochMs ?? null,
              nextVersion,
              record.updatedAtEpochMs,
              record.ownerId,
              knownVersion,
            ],
          );
          if ((updateRes.rowCount ?? 0) === 0) {
            throw Object.assign(
              new Error(`Optimistic concurrency conflict for build ${record.buildId} (expected row_version=${knownVersion}).`),
              { code: 'REA_CONCURRENCY_CONFLICT' },
            );
          }
        } else {
          await client.query(
            `INSERT INTO apk_rebuild_jobs (
               build_id, owner_id, project_id, idempotency_key, initiated_by, mode, target_format,
               source_apk_sha256, signing_profile_id, revision_ids_json,
               has_resource_edits, has_manifest_edits, has_smali_edits,
               overlay_artifact_id, edits_json, transformations_json,
               allow_unsigned_output, split_entries_json, smali_dir_relative_path,
               status, worker_job_id, retry_count, max_retries, planned_steps_json,
               output_artifact_json, error_code, error_message, correlation_id,
               dispatch_outbox_status, dispatch_attempts, last_dispatch_error,
               attempt_number, last_event_seq, seen_event_ids_json, last_heartbeat_at_ms,
               release_decision, row_version, created_at_ms, updated_at_ms
             ) VALUES (
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15::jsonb,$16::jsonb,
               $17,$18::jsonb,$19,$20,$21,$22,$23,$24::jsonb,
               $25::jsonb,$26,$27,$28,$29,$30,$31,$32,$33,$34::jsonb,$35,'NO-GO',$36,$37,$38
             )`,
            [
              record.buildId,
              record.ownerId,
              record.projectId,
              record.idempotencyKey,
              record.initiatedBy,
              record.mode,
              record.targetFormat,
              record.sourceApkSha256,
              record.signingProfileId,
              JSON.stringify(record.revisionIds),
              record.hasResourceEdits,
              record.hasManifestEdits,
              record.hasSmaliEdits,
              record.overlayArtifactId ?? null,
              JSON.stringify(record.edits ?? []),
              JSON.stringify(record.transformations ?? []),
              Boolean(record.allowUnsignedOutput),
              JSON.stringify(record.splitEntries ?? []),
              record.smaliDirRelativePath ?? null,
              record.status,
              record.workerJobId,
              record.retryCount,
              record.maxRetries,
              JSON.stringify(record.plannedSteps),
              record.outputArtifact ? JSON.stringify(record.outputArtifact) : null,
              record.errorCode,
              record.errorMessage,
              record.correlationId ?? null,
              record.dispatchOutboxStatus ?? 'pending',
              record.dispatchAttempts ?? 0,
              record.lastDispatchError ?? null,
              record.attemptNumber ?? 1,
              record.lastEventSeq ?? 0,
              JSON.stringify(record.seenEventIds ?? []),
              record.lastHeartbeatAtEpochMs ?? null,
              1,
              record.createdAtEpochMs,
              record.updatedAtEpochMs,
            ],
          );

          await client.query(
            `INSERT INTO apk_rebuild_idempotency (owner_id, project_id, idempotency_key, build_id, created_at_ms)
             VALUES ($1, $2, $3, $4, $5)`,
            [
              record.ownerId,
              record.projectId,
              record.idempotencyKey,
              record.buildId,
              record.createdAtEpochMs,
            ],
          );
        }

        for (const attempt of record.attempts ?? []) {
          await client.query(
            `INSERT INTO apk_rebuild_attempts (
               build_id, attempt_number, worker_job_id, status, started_at_ms, finished_at_ms, error_code, error_message
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             ON CONFLICT (build_id, attempt_number) DO UPDATE SET
               worker_job_id = EXCLUDED.worker_job_id,
               status = EXCLUDED.status,
               finished_at_ms = EXCLUDED.finished_at_ms,
               error_code = EXCLUDED.error_code,
               error_message = EXCLUDED.error_message`,
            [
              record.buildId,
              attempt.attemptNumber,
              attempt.workerJobId,
              attempt.status,
              attempt.startedAtEpochMs,
              attempt.finishedAtEpochMs,
              attempt.errorCode,
              attempt.errorMessage,
            ],
          );
        }

        for (let idx = 0; idx < record.checkpoints.length; idx += 1) {
          const cp = record.checkpoints[idx]!;
          const eventId = `cp_${idx + 1}_${cp.stage}`;
          await client.query(
            `INSERT INTO apk_rebuild_stage_events (
               build_id, event_id, sequence, stage, status, output_sha256_hex, detail, recorded_at_ms
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             ON CONFLICT (build_id, event_id) DO NOTHING`,
            [
              record.buildId,
              eventId,
              idx + 1,
              cp.stage,
              cp.status,
              cp.outputSha256Hex,
              cp.detail,
              cp.recordedAtEpochMs,
            ],
          );
        }

        const outboxAction = options?.outboxAction ?? 'submit';
        const outboxId = `obx_${record.buildId}_${outboxAction}`;
        await client.query(
          `INSERT INTO apk_rebuild_dispatch_outbox (
             outbox_id, build_id, owner_id, action, status, attempts, next_attempt_at_ms, last_error, updated_at_ms
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (outbox_id) DO UPDATE SET
             status = EXCLUDED.status,
             attempts = EXCLUDED.attempts,
             next_attempt_at_ms = EXCLUDED.next_attempt_at_ms,
             last_error = EXCLUDED.last_error,
             updated_at_ms = EXCLUDED.updated_at_ms`,
          [
            outboxId,
            record.buildId,
            record.ownerId,
            outboxAction,
            record.dispatchOutboxStatus ?? 'pending',
            record.dispatchAttempts ?? 0,
            record.updatedAtEpochMs,
            record.lastDispatchError ?? null,
            record.updatedAtEpochMs,
          ],
        );

        if (record.outputArtifact) {
          const art = record.outputArtifact;
          await client.query(
            `INSERT INTO apk_rebuild_artifacts (
               artifact_id, build_id, owner_id, project_id, file_name, sha256_hex, byte_size,
               signer_cert_sha256, schemes_verified_json, zip_aligned, aligned_16kb, created_at_ms
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12)
             ON CONFLICT (artifact_id) DO NOTHING`,
            [
              art.artifactId,
              record.buildId,
              record.ownerId,
              record.projectId,
              art.fileName,
              art.sha256Hex,
              art.byteSize,
              art.signerCertSha256,
              JSON.stringify(art.schemesVerified),
              art.zipAligned,
              art.aligned16Kb,
              record.updatedAtEpochMs,
            ],
          );
        }

        if (options?.auditEvent) {
          await client.query(
            `INSERT INTO apk_rebuild_audit_events (
               audit_id, build_id, owner_id, event_type, detail, created_at_ms
             ) VALUES ($1,$2,$3,$4,$5,$6)`,
            [
              `aud_${randomUUID().slice(0, 12)}`,
              record.buildId,
              record.ownerId,
              options.auditEvent.eventType,
              options.auditEvent.detail.slice(0, 500),
              options.auditEvent.createdAtEpochMs ?? record.updatedAtEpochMs,
            ],
          );
        }

        return nextVersion;
      });

      rowVersions.set(record.buildId, outcome);
      return { ok: true, version: outcome };
    } catch (err) {
      const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : '';
      if (code === 'REA_CONCURRENCY_CONFLICT') {
        return {
          ok: false,
          code: 'CONCURRENCY_CONFLICT',
          message: err instanceof Error ? err.message : 'Optimistic concurrency conflict.',
        };
      }
      if (code === '23505') {
        return {
          ok: false,
          code: 'DUPLICATE_IDEMPOTENCY',
          message: 'Duplicate rebuild idempotency key rejected by unique constraint.',
        };
      }
      throw err;
    }
  }

  async function listDueOutboxEntries(nowEpochMs: number, limit = 25): Promise<OutboxEntryRecord[]> {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const res = await pool.query(
      `SELECT * FROM apk_rebuild_dispatch_outbox
       WHERE status = 'pending' AND next_attempt_at_ms <= $1
       ORDER BY next_attempt_at_ms ASC
       LIMIT $2`,
      [nowEpochMs, safeLimit],
    );
    return res.rows.map((row) => ({
      outboxId: String(row['outbox_id'] ?? ''),
      buildId: String(row['build_id'] ?? ''),
      ownerId: String(row['owner_id'] ?? ''),
      action: (String(row['action'] ?? 'submit') as OutboxEntryRecord['action']),
      status: (String(row['status'] ?? 'pending') as OutboxEntryRecord['status']),
      attempts: asNumber(row['attempts'], 0),
      nextAttemptAtEpochMs: asNumber(row['next_attempt_at_ms'], 0),
      lastError: typeof row['last_error'] === 'string' ? row['last_error'] : null,
      updatedAtEpochMs: asNumber(row['updated_at_ms'], 0),
    }));
  }

  return {
    getStorageMode: () => 'postgres',
    loadAll,
    saveRecord,
    listDueOutboxEntries,
    close: pool.end ? () => pool.end!() : undefined,
  };
}

/**
 * Creates a PostgreSQL-backed rebuild repository when SQL_* env vars are set.
 * Fails closed when durable storage is required in production without SQL_*.
 * Returns null only when SQL_* is unconfigured in non-production or when
 * REA_ALLOW_MEMORY_STORE=true is explicitly set.
 */
export function createSharedRebuildRepository(
  env: NodeJS.ProcessEnv = process.env,
): SharedApkRebuildRepository | null {
  if (isSqlConfigured(env)) {
    const pool = new Pool({
      host: env['SQL_HOST']?.trim(),
      user: env['SQL_USER']?.trim(),
      password: env['SQL_PASSWORD'],
      database: env['SQL_DB_NAME']?.trim(),
      port: Number(env['SQL_PORT'] || 5432),
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ssl: resolvePgSslConfig(env),
    });
    pool.on('error', (err) => {
      console.error('Rebuild repository pool error:', err instanceof Error ? err.message : 'Unknown error');
    });
    return createPostgresApkRebuildRepository(pool);
  }

  if (isDurableStoreRequired(env)) {
    const missing = getMissingSqlEnvVars(env);
    throw new Error(
      `Refusing silent fallback to tmpdir/in-memory rebuild store: durable PostgreSQL storage is required. Missing: ${missing.join(', ')}. Configure SQL_* variables or explicitly set REA_ALLOW_MEMORY_STORE=true for ephemeral testing.`,
    );
  }

  return null;
}

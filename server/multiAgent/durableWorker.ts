import { randomBytes } from 'node:crypto';
import type { AgentJobRecord, JobType } from '../../src/features/ai/multiAgent/types.ts';
import type { MultiAgentOrchestrator } from './orchestrator.ts';
import { classifyJobError, computeRetryBackoffMs } from './retryPolicy.ts';
import { redactForPersistence } from './store/redact.ts';

export interface DurableJobWorkerOptions {
  workerId?: string;
  pollIntervalMs?: number;
  leaseDurationMs?: number;
  heartbeatIntervalMs?: number;
  maxConcurrentJobs?: number;
  defaultMaxAttempts?: number;
  shutdownDrainTimeoutMs?: number;
  nowIsoFn?: () => string;
}

export interface DurableWorkerStats {
  workerId: string;
  running: boolean;
  shuttingDown: boolean;
  activeJobs: number;
  maxConcurrentJobs: number;
  pollIntervalMs: number;
  leaseDurationMs: number;
}

function defaultWorkerId(): string {
  const host = process.env.HOSTNAME?.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'node';
  const suffix = randomBytes(3).toString('hex');
  return `worker_${host}_${process.pid}_${suffix}`;
}

/**
 * PostgreSQL-backed (or store-backed) durable background worker that replaces
 * fire-and-forget route promises with transactional job claims, heartbeats,
 * lease recovery, retry backoff with jitter, dead-lettering, and graceful shutdown.
 */
export class DurableJobWorker {
  readonly workerId: string;
  private readonly pollIntervalMs: number;
  private readonly leaseDurationMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly maxConcurrentJobs: number;
  private readonly defaultMaxAttempts: number;
  private readonly shutdownDrainTimeoutMs: number;
  private readonly nowIsoFn: () => string;

  private started = false;
  private shuttingDown = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null;
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly trackedOwners = new Map<string, string | null>(); // ownerId -> latest projectId
  private tickRunning = false;
  private seq = 0;

  constructor(
    private readonly orchestrator: MultiAgentOrchestrator,
    opts: DurableJobWorkerOptions = {},
  ) {
    this.workerId = opts.workerId ?? defaultWorkerId();
    this.pollIntervalMs = Math.max(100, opts.pollIntervalMs ?? 2_000);
    this.leaseDurationMs = Math.max(5_000, opts.leaseDurationMs ?? 45_000);
    this.heartbeatIntervalMs = Math.max(
      1_000,
      Math.min(Math.floor(this.leaseDurationMs / 3), opts.heartbeatIntervalMs ?? 12_000),
    );
    this.maxConcurrentJobs = Math.max(1, Math.min(20, opts.maxConcurrentJobs ?? 3));
    this.defaultMaxAttempts = Math.max(1, Math.min(10, opts.defaultMaxAttempts ?? 5));
    this.shutdownDrainTimeoutMs = Math.max(500, opts.shutdownDrainTimeoutMs ?? 10_000);
    this.nowIsoFn = opts.nowIsoFn ?? (() => new Date().toISOString());
  }

  getStats(): DurableWorkerStats {
    return {
      workerId: this.workerId,
      running: this.started && !this.shuttingDown,
      shuttingDown: this.shuttingDown,
      activeJobs: this.inFlight.size,
      maxConcurrentJobs: this.maxConcurrentJobs,
      pollIntervalMs: this.pollIntervalMs,
      leaseDurationMs: this.leaseDurationMs,
    };
  }

  async enqueueRunJob(input: {
    runId: string;
    ownerId: string;
    workspaceId?: string | null;
    jobType: JobType;
    idempotencyKey?: string;
    maxAttempts?: number;
    wakeNow?: boolean;
  }): Promise<AgentJobRecord> {
    const nowIso = this.nowIsoFn();
    this.seq += 1;
    const job: AgentJobRecord = {
      id: `job_${Date.now()}_${this.seq}`,
      runId: input.runId,
      ownerId: input.ownerId,
      workspaceId: input.workspaceId ?? null,
      jobType: input.jobType,
      status: 'queued',
      currentAgent: null,
      currentStep: input.jobType === 'resume_run' ? 'Resuming from checkpoint' : 'Queued for execution',
      attemptCount: 0,
      maxAttempts: input.maxAttempts ?? this.defaultMaxAttempts,
      nextAttemptAt: nowIso,
      leaseOwner: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
      checkpointId: null,
      cancelRequested: false,
      idempotencyKey: input.idempotencyKey ?? null,
      lastError: null,
      result: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
    };
    const saved = await this.orchestrator.store.enqueueJob(job);
    if (this.started && !this.shuttingDown && input.wakeNow !== false) {
      void this.tick();
    }
    return saved;
  }

  async cancelRunJobs(runId: string): Promise<number> {
    return this.orchestrator.store.requestJobCancel(runId, this.nowIsoFn());
  }

  async start(): Promise<{ requeued: number; deadLettered: number }> {
    if (this.started) return { requeued: 0, deadLettered: 0 };
    this.shuttingDown = false;
    this.started = true;

    const recovered = await this.orchestrator.store
      .recoverExpiredJobs(this.nowIsoFn())
      .catch((err) => {
        console.warn(
          'DurableJobWorker startup recovery warning:',
          err instanceof Error ? err.message : 'Unknown error',
        );
        return { requeued: 0, deadLettered: 0 };
      });

    this.pollTimer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    if (typeof this.pollTimer.unref === 'function') {
      this.pollTimer.unref();
    }

    const maintenanceIntervalMs = Math.max(15_000, this.leaseDurationMs);
    this.maintenanceTimer = setInterval(() => {
      void this.runMaintenance();
    }, maintenanceIntervalMs);
    if (typeof this.maintenanceTimer.unref === 'function') {
      this.maintenanceTimer.unref();
    }

    // Immediately try claiming any recovered or queued work
    void this.tick();
    return recovered;
  }

  /**
   * Reconciles expired jobs/leases, emits lease-expiry alerts, and records
   * presence heartbeats for active owners when Workforce V2 flags are enabled.
   * Exposed publicly so tests can invoke deterministic maintenance cycles.
   */
  async runMaintenance(nowIso = this.nowIsoFn()): Promise<{
    recoveredJobs: { requeued: number; deadLettered: number };
    expiredLeases: number;
  }> {
    const recoveredJobs = await this.orchestrator.store
      .recoverExpiredJobs(nowIso)
      .catch(() => ({ requeued: 0, deadLettered: 0 }));

    let expiredLeases = 0;
    const flags = this.orchestrator.getWorkforceFlags();
    if (flags.effective.workforce_v2_enabled) {
      const nowMs = Date.parse(nowIso) || Date.now();
      for (const [ownerId, projectId] of this.trackedOwners.entries()) {
        if (projectId) {
          this.seq += 1;
          await this.orchestrator.store
            .recordPresenceHeartbeat({
              heartbeatId: `hb_w_${Date.now()}_${this.seq}`,
              ownerId,
              projectId,
              workerId: this.workerId,
              nodeType: 'worker',
              presenceState: this.inFlight.size > 0 ? 'busy' : 'idle',
              staleAfterMs: this.leaseDurationMs * 2,
              recordedAt: nowIso,
              metadata: { activeJobs: this.inFlight.size },
            })
            .catch(() => {});
        }
        if (flags.effective.isolated_workspaces_enabled) {
          const expired = this.orchestrator.leases.reconcileExpiredLeases(ownerId, nowMs);
          expiredLeases += expired.length;
          for (const lease of expired) {
            this.orchestrator.alerts.recordAlert({
              ownerId,
              projectId: lease.projectId,
              dedupKey: `lease-expired:${lease.leaseId}`,
              category: 'lease_expiry',
              severity: 'warning',
              title: `Lease expired: ${lease.resourcePath}`,
              message: `Worker "${lease.workerId}" lease on "${lease.resourcePath}" expired (fencingToken=${lease.fencingToken}).`,
              sourceType: 'lease',
              sourceId: lease.leaseId,
              metadata: { taskId: lease.taskId, fencingToken: lease.fencingToken },
              nowIso,
            });
            await this.orchestrator.liveStream
              .publishAndBroadcast({
                ownerId,
                projectId: lease.projectId,
                runId: null,
                eventType: 'LEASE_EXPIRED',
                payload: {
                  leaseId: lease.leaseId,
                  workerId: lease.workerId,
                  taskId: lease.taskId,
                  resourcePath: lease.resourcePath,
                  fencingToken: lease.fencingToken,
                },
                idempotencyKey: `lease-expired:${lease.leaseId}`,
                nowIso,
              })
              .catch(() => {});
          }
        }
      }
      await this.orchestrator.flushWorkforceState();
    }

    return { recoveredJobs, expiredLeases };
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.shuttingDown = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.maintenanceTimer) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = null;
    }

    const active = Array.from(this.inFlight.entries());
    if (active.length > 0) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      await Promise.race([
        Promise.allSettled(active.map(([, p]) => p)),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.shutdownDrainTimeoutMs);
        }),
      ]);
      if (timer) clearTimeout(timer);

      // Release any still-running jobs cleanly back to queued so another worker resumes immediately
      const nowIso = this.nowIsoFn();
      await Promise.allSettled(
        Array.from(this.inFlight.keys()).map((jobId) =>
          this.orchestrator.store.releaseJobForWait({
            jobId,
            workerId: this.workerId,
            status: 'queued',
            nowIso,
            nextAttemptAt: nowIso,
            lastError: 'Released gracefully during worker shutdown.',
          }),
        ),
      );
    }

    await this.orchestrator.flushWorkforceState().catch(() => {});
    this.started = false;
  }

  /**
   * Claims and dispatches eligible jobs up to maxConcurrentJobs.
   * Exposed publicly so unit tests can drive deterministic ticks without timers.
   */
  async tick(): Promise<number> {
    if (this.shuttingDown || this.tickRunning) return 0;
    this.tickRunning = true;
    let claimedCount = 0;

    try {
      while (!this.shuttingDown && this.inFlight.size < this.maxConcurrentJobs) {
        const job = await this.orchestrator.store.claimNextJobAtomic({
          workerId: this.workerId,
          leaseDurationMs: this.leaseDurationMs,
          nowIso: this.nowIsoFn(),
        });
        if (!job) break;
        claimedCount += 1;
        const execution = this.runClaimedJob(job).finally(() => {
          this.inFlight.delete(job.id);
        });
        this.inFlight.set(job.id, execution);
      }
    } catch (err) {
      console.warn(
        'DurableJobWorker tick warning:',
        err instanceof Error ? err.message : 'Unknown error',
      );
    } finally {
      this.tickRunning = false;
    }

    return claimedCount;
  }

  async waitForIdle(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled(Array.from(this.inFlight.values()));
    }
  }

  private async runClaimedJob(job: AgentJobRecord): Promise<void> {
    const startNow = this.nowIsoFn();
    const runMeta = await this.orchestrator.store.getRun(job.runId, job.ownerId).catch(() => null);
    const projectId = runMeta?.projectId ?? this.trackedOwners.get(job.ownerId) ?? null;
    this.trackedOwners.set(job.ownerId, projectId);
    if (job.cancelRequested) {
      await this.orchestrator.store.completeJobAtomic({
        jobId: job.id,
        workerId: this.workerId,
        status: 'cancelled',
        nowIso: startNow,
      });
      return;
    }

    const renewed = await this.orchestrator.store.renewJobLeaseAtomic({
      jobId: job.id,
      workerId: this.workerId,
      leaseDurationMs: this.leaseDurationMs,
      nowIso: startNow,
      status: 'running',
      currentStep: job.jobType === 'resume_run' ? 'Resuming orchestration' : 'Executing run',
    });
    if (!renewed.ok) {
      if (renewed.cancelRequested) {
        await this.orchestrator.store.completeJobAtomic({
          jobId: job.id,
          workerId: this.workerId,
          status: 'cancelled',
          nowIso: this.nowIsoFn(),
        });
      }
      return;
    }

    const heartbeat = setInterval(() => {
      void this.orchestrator.store
        .renewJobLeaseAtomic({
          jobId: job.id,
          workerId: this.workerId,
          leaseDurationMs: this.leaseDurationMs,
          nowIso: this.nowIsoFn(),
        })
        .catch(() => {});
    }, this.heartbeatIntervalMs);
    if (typeof heartbeat.unref === 'function') {
      heartbeat.unref();
    }

    try {
      const outcome =
        job.jobType === 'resume_run'
          ? await this.orchestrator.resumeAndExecute({
              ownerId: job.ownerId,
              runId: job.runId,
            })
          : await this.orchestrator.executeRun({
              ownerId: job.ownerId,
              runId: job.runId,
            });

      const endIso = this.nowIsoFn();

      if (!outcome.ok) {
        await this.handleJobFailure(job, new Error(outcome.error), endIso);
        return;
      }

      const { run, latestCheckpoint } = outcome.snapshot;
      const checkpointId = latestCheckpoint?.id ?? run.lastCheckpointId ?? null;
      const pendingClient = this.orchestrator.toolBroker.listPendingClientRequests(
        run.id,
        job.ownerId,
      );

      if (run.status === 'WAITING_FOR_APPROVAL') {
        await this.orchestrator.store.releaseJobForWait({
          jobId: job.id,
          workerId: this.workerId,
          status: 'waiting_for_approval',
          nowIso: endIso,
          checkpointId,
        });
        return;
      }

      if (run.status === 'PAUSED') {
        const cpState = (latestCheckpoint?.state ?? {}) as {
          pauseReason?: string;
          resumeAfterIso?: string | null;
        };
        if (cpState.pauseReason === 'QUOTA_EXHAUSTED') {
          const retryMs = computeRetryBackoffMs({ attemptCount: job.attemptCount, baseMs: 15_000, maxMs: 120_000 });
          const nextAttemptAt =
            typeof cpState.resumeAfterIso === 'string' && Number.isFinite(Date.parse(cpState.resumeAfterIso))
              ? cpState.resumeAfterIso
              : new Date(Date.parse(endIso) + retryMs).toISOString();
          await this.orchestrator.store.releaseJobForWait({
            jobId: job.id,
            workerId: this.workerId,
            status: 'retry_wait',
            nowIso: endIso,
            nextAttemptAt,
            checkpointId,
            lastError: 'Paused on API quota window; scheduled for durable retry.',
          });
          return;
        }
        await this.orchestrator.store.releaseJobForWait({
          jobId: job.id,
          workerId: this.workerId,
          status: pendingClient.length > 0 ? 'waiting_for_device' : 'waiting_for_approval',
          nowIso: endIso,
          checkpointId,
        });
        return;
      }

      if (pendingClient.length > 0 && run.status !== 'COMPLETED' && run.status !== 'CANCELLED' && run.status !== 'FAILED') {
        await this.orchestrator.store.releaseJobForWait({
          jobId: job.id,
          workerId: this.workerId,
          status: 'waiting_for_device',
          nowIso: endIso,
          checkpointId,
        });
        return;
      }

      const terminalStatus =
        run.status === 'CANCELLED'
          ? 'cancelled'
          : run.status === 'FAILED'
            ? 'failed'
            : 'completed';

      await this.orchestrator.store.completeJobAtomic({
        jobId: job.id,
        workerId: this.workerId,
        status: terminalStatus,
        nowIso: endIso,
        checkpointId,
        result: {
          runStatus: run.status,
          taskCount: outcome.snapshot.tasks.length,
          evidenceCount: outcome.snapshot.evidence.length,
        },
      });
    } catch (err) {
      await this.handleJobFailure(job, err, this.nowIsoFn());
    } finally {
      clearInterval(heartbeat);
    }
  }

  private async handleJobFailure(
    job: AgentJobRecord,
    error: unknown,
    nowIso: string,
  ): Promise<void> {
    const classified = classifyJobError(error);
    if (classified.retryable && job.attemptCount < job.maxAttempts) {
      const delayMs = computeRetryBackoffMs({
        attemptCount: job.attemptCount,
        retryAfterMs: classified.retryAfterMs,
      });
      const baseMs = Date.parse(nowIso);
      const nextAttemptAt = new Date(
        (Number.isFinite(baseMs) ? baseMs : Date.now()) + delayMs,
      ).toISOString();
      await this.orchestrator.store.releaseJobForWait({
        jobId: job.id,
        workerId: this.workerId,
        status: 'retry_wait',
        nowIso,
        nextAttemptAt,
        lastError: classified.sanitizedMessage,
      });
      return;
    }

    const safeError = String(redactForPersistence(classified.sanitizedMessage)).slice(0, 420);
    await this.orchestrator.store.completeJobAtomic({
      jobId: job.id,
      workerId: this.workerId,
      status: 'dead_letter',
      nowIso,
      lastError: safeError,
    });
    if (this.orchestrator.getWorkforceFlags().effective.workforce_v2_enabled) {
      const runMeta = await this.orchestrator.store.getRun(job.runId, job.ownerId).catch(() => null);
      const projectId = runMeta?.projectId ?? this.trackedOwners.get(job.ownerId) ?? null;
      if (projectId) {
        this.orchestrator.alerts.recordAlert({
          ownerId: job.ownerId,
          projectId,
          dedupKey: `job-dead-letter:${job.id}`,
          category: 'worker_crash',
          severity: 'critical',
          title: `Worker job dead-lettered`,
          message: `Job "${job.id}" for run "${job.runId}" exhausted retries: ${safeError}`,
          sourceType: 'job',
          sourceId: job.id,
          metadata: { runId: job.runId, attemptCount: job.attemptCount },
          nowIso,
        });
      }
      await this.orchestrator.liveStream
        .publishAndBroadcast({
          ownerId: job.ownerId,
          projectId,
          runId: job.runId,
          eventType: 'JOB_DEAD_LETTERED',
          payload: { jobId: job.id, attemptCount: job.attemptCount, error: safeError },
          idempotencyKey: `dead-letter:${job.id}`,
          nowIso,
        })
        .catch(() => {});
      await this.orchestrator.flushWorkforceState().catch(() => {});
    }
  }
}

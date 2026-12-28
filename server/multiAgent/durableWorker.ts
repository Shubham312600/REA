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
  private readonly inFlight = new Map<string, Promise<void>>();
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

    // Immediately try claiming any recovered or queued work
    void this.tick();
    return recovered;
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.shuttingDown = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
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

    await this.orchestrator.store.completeJobAtomic({
      jobId: job.id,
      workerId: this.workerId,
      status: 'dead_letter',
      nowIso,
      lastError: String(redactForPersistence(classified.sanitizedMessage)).slice(0, 420),
    });
  }
}

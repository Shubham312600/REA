import { redactForPersistence } from './store/redact.ts';
import type { DependencyAdvisory, DependencyRiskLevel } from './supplyChainAuditor.ts';

export type AdvisoryEcosystem = 'npm' | 'Maven';

export interface AdvisoryPackageQuery {
  ecosystem: AdvisoryEcosystem;
  name: string;
  version?: string;
}

export type LiveAdvisoryStatus =
  | 'disabled'
  | 'queried'
  | 'rate_limited'
  | 'unavailable';

export interface LiveAdvisoryMetadata {
  provider: 'osv.dev';
  queriedPackages: number;
  cacheHits: number;
  fetchedAdvisories: number;
  error: string | null;
}

export interface AdvisoryQueryResult {
  status: LiveAdvisoryStatus;
  advisories: DependencyAdvisory[];
  meta: LiveAdvisoryMetadata;
}

export interface OsvAdvisoryProviderOptions {
  env?: Readonly<Record<string, string | undefined>>;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  cacheTtlMs?: number;
  maxCacheEntries?: number;
  maxBatchSize?: number;
  maxDetailFetches?: number;
  rateLimitMaxPerMinute?: number;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

interface CacheEntry {
  expiresAt: number;
  advisories: DependencyAdvisory[];
}

interface RateBucket {
  windowStartMs: number;
  count: number;
}

const OSV_QUERY_BATCH_URL = 'https://api.osv.dev/v1/querybatch';
const OSV_VULN_DETAIL_BASE = 'https://api.osv.dev/v1/vulns/';
const SAFE_VULN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/;
const SAFE_PKG_NAME_RE = /^[@A-Za-z0-9._:/-]{1,180}$/;
const CLEAN_VERSION_RE = /^[0-9]+(?:\.[0-9]+){0,3}(?:-[A-Za-z0-9._-]+)?$/;

const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000;
const DEFAULT_MAX_CACHE_ENTRIES = 500;
const DEFAULT_MAX_BATCH_SIZE = 64;
const DEFAULT_MAX_DETAIL_FETCHES = 12;
const DEFAULT_RATE_LIMIT_PER_MIN = 10;
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_RESPONSE_BYTES = 512 * 1024;

export function isLiveAdvisoriesEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return String(env.REA_FF_LIVE_ADVISORIES ?? '').trim().toLowerCase() === 'true';
}

function normalizeLookupVersion(specifier: string): string | undefined {
  const trimmed = specifier.trim();
  if (!trimmed || trimmed === '*' || trimmed === 'latest' || trimmed === 'next') return undefined;
  if (/^(?:http|https|git|github|file):/i.test(trimmed)) return undefined;
  if (trimmed.includes('||') || trimmed.includes(' ') || trimmed.includes('x') || trimmed.includes('+')) {
    return undefined;
  }
  const stripped = trimmed.replace(/^[\^~=v]+/, '');
  return CLEAN_VERSION_RE.test(stripped) ? stripped : undefined;
}

function mapOsvSeverity(raw: unknown): DependencyRiskLevel {
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase();
    if (upper === 'CRITICAL') return 'CRITICAL';
    if (upper === 'HIGH') return 'HIGH';
    if (upper === 'MODERATE' || upper === 'MEDIUM') return 'MEDIUM';
    if (upper === 'LOW') return 'LOW';
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw >= 9.0) return 'CRITICAL';
    if (raw >= 7.0) return 'HIGH';
    if (raw >= 4.0) return 'MEDIUM';
    return 'LOW';
  }
  return 'HIGH';
}

function parseCvssBaseScore(scoreText: unknown): number | null {
  if (typeof scoreText !== 'string') return null;
  const num = Number.parseFloat(scoreText.trim());
  return Number.isFinite(num) && num >= 0 && num <= 10 ? num : null;
}

function extractFixedVersion(affected: unknown, pkgName: string): string | undefined {
  if (!Array.isArray(affected)) return undefined;
  for (const item of affected) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as {
      package?: { name?: string };
      ranges?: Array<{ events?: Array<{ fixed?: string }> }>;
    };
    if (obj.package?.name && obj.package.name !== pkgName) continue;
    for (const range of obj.ranges ?? []) {
      for (const ev of range.events ?? []) {
        if (typeof ev.fixed === 'string' && ev.fixed.trim()) {
          return ev.fixed.trim().slice(0, 64);
        }
      }
    }
  }
  return undefined;
}

/**
 * Extracts bounded, deduplicated npm and Maven dependency queries from raw manifests.
 * Skips unpinned, URL, git, and local file specifiers.
 */
export function extractPackageQueriesFromManifests(
  packageJsonContent: string,
  gradleFiles: ReadonlyArray<{ path: string; content: string }> = [],
  maxBatchSize = DEFAULT_MAX_BATCH_SIZE,
): AdvisoryPackageQuery[] {
  const queries: AdvisoryPackageQuery[] = [];
  const seen = new Set<string>();
  const cap = Math.max(1, Math.min(maxBatchSize, 128));

  const pushQuery = (ecosystem: AdvisoryEcosystem, rawName: string, rawVersion: string) => {
    if (queries.length >= cap) return;
    const name = rawName.trim();
    if (!SAFE_PKG_NAME_RE.test(name)) return;
    const version = normalizeLookupVersion(rawVersion);
    if (!version) return;
    const key = `${ecosystem}:${name}@${version}`;
    if (seen.has(key)) return;
    seen.add(key);
    queries.push({ ecosystem, name, version });
  };

  try {
    const parsed = JSON.parse(packageJsonContent) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const section of ['dependencies', 'devDependencies']) {
        const deps = parsed[section];
        if (!deps || typeof deps !== 'object' || Array.isArray(deps)) continue;
        for (const [name, spec] of Object.entries(deps as Record<string, unknown>)) {
          if (typeof spec === 'string') pushQuery('npm', name, spec);
        }
      }
    }
  } catch {
    // Invalid package.json is already reported by auditSupplyChain().
  }

  for (const gf of gradleFiles) {
    const depRe =
      /\b(?:implementation|api|testImplementation|androidTestImplementation|ksp|kapt|classpath)\s*\(?\s*['"]([^'"]+)['"]/g;
    let m: RegExpExecArray | null;
    while ((m = depRe.exec(gf.content)) !== null) {
      const parts = m[1]!.split(':');
      if (parts.length >= 3 && parts[0] && parts[1] && parts[2]) {
        pushQuery('Maven', `${parts[0]}:${parts[1]}`, parts[2]);
      }
    }
  }

  return queries;
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const contentLength = response.headers?.get?.('content-length');
  if (contentLength) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`OSV response exceeded ${maxBytes} bytes.`);
    }
  }
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error(`OSV response exceeded ${maxBytes} bytes.`);
  }
  return JSON.parse(text) as unknown;
}

/**
 * Opt-in, HTTPS-only OSV.dev advisory provider (`REA_FF_LIVE_ADVISORIES=true`).
 * - Fixed host allowlist (`api.osv.dev` only, `redirect: 'error'`).
 * - Bounded in-memory TTL cache + per-owner fixed-window rate limit.
 * - Strict timeouts, response byte caps, and secret redaction.
 * - Fails closed to honest `disabled` / `rate_limited` / `unavailable` status.
 */
export class OsvAdvisoryProvider {
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly fetchImpl: typeof fetch;
  private readonly nowMs: () => number;
  private readonly cacheTtlMs: number;
  private readonly maxCacheEntries: number;
  private readonly maxBatchSize: number;
  private readonly maxDetailFetches: number;
  private readonly rateLimitMaxPerMinute: number;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  private readonly cache = new Map<string, CacheEntry>();
  private readonly detailCache = new Map<string, { expiresAt: number; data: { severity: DependencyRiskLevel; summary: string; affected?: unknown } }>();
  private readonly rateBuckets = new Map<string, RateBucket>();

  constructor(options: OsvAdvisoryProviderOptions = {}) {
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.cacheTtlMs = Math.max(1_000, options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS);
    this.maxCacheEntries = Math.max(10, options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES);
    this.maxBatchSize = Math.max(1, Math.min(options.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE, 128));
    this.maxDetailFetches = Math.max(0, Math.min(options.maxDetailFetches ?? DEFAULT_MAX_DETAIL_FETCHES, 32));
    this.rateLimitMaxPerMinute = Math.max(1, options.rateLimitMaxPerMinute ?? DEFAULT_RATE_LIMIT_PER_MIN);
    this.timeoutMs = Math.max(500, Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 15_000));
    this.maxResponseBytes = Math.max(16 * 1024, options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES);
  }

  private setCache(key: string, advisories: DependencyAdvisory[], now: number): void {
    if (this.cache.size >= this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) this.cache.delete(oldestKey);
    }
    this.cache.set(key, {
      expiresAt: now + this.cacheTtlMs,
      advisories,
    });
  }

  private checkRateLimit(ownerId: string, now: number): boolean {
    const key = ownerId || 'anonymous';
    const existing = this.rateBuckets.get(key);
    if (!existing || now - existing.windowStartMs >= 60_000) {
      if (this.rateBuckets.size > 1_000) {
        this.rateBuckets.clear();
      }
      this.rateBuckets.set(key, { windowStartMs: now, count: 1 });
      return true;
    }
    if (existing.count >= this.rateLimitMaxPerMinute) {
      return false;
    }
    existing.count += 1;
    return true;
  }

  private async fetchJsonWithTimeout(url: string, init: RequestInit): Promise<unknown> {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'api.osv.dev') {
      throw new Error('Blocked outbound advisory URL outside api.osv.dev HTTPS allowlist.');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(parsed.toString(), {
        ...init,
        redirect: 'error',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`OSV.dev returned HTTP ${res.status}.`);
      }
      return await readBoundedJson(res, this.maxResponseBytes);
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchVulnDetails(
    vulnId: string,
    now: number,
  ): Promise<{ severity: DependencyRiskLevel; summary: string; affected?: unknown } | null> {
    if (!SAFE_VULN_ID_RE.test(vulnId)) return null;
    const cached = this.detailCache.get(vulnId);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }
    try {
      const raw = (await this.fetchJsonWithTimeout(`${OSV_VULN_DETAIL_BASE}${encodeURIComponent(vulnId)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })) as {
        summary?: string;
        details?: string;
        database_specific?: { severity?: string };
        severity?: Array<{ type?: string; score?: string }>;
        affected?: unknown;
      };
      const dbSeverity = raw?.database_specific?.severity;
      const cvss = Array.isArray(raw?.severity)
        ? parseCvssBaseScore(raw.severity[0]?.score)
        : null;
      const severity = dbSeverity ? mapOsvSeverity(dbSeverity) : cvss !== null ? mapOsvSeverity(cvss) : 'HIGH';
      const rawSummary =
        typeof raw?.summary === 'string' && raw.summary.trim()
          ? raw.summary.trim()
          : typeof raw?.details === 'string' && raw.details.trim()
            ? raw.details.trim().split(/\r?\n/, 1)[0]!
            : `Known advisory ${vulnId} reported by OSV.dev.`;
      const data = {
        severity,
        summary: String(redactForPersistence(rawSummary)).slice(0, 220),
        affected: raw?.affected,
      };
      if (this.detailCache.size >= this.maxCacheEntries) {
        const oldest = this.detailCache.keys().next().value;
        if (oldest !== undefined) this.detailCache.delete(oldest);
      }
      this.detailCache.set(vulnId, { expiresAt: now + this.cacheTtlMs, data });
      return data;
    } catch {
      return null;
    }
  }

  async queryAdvisories(input: {
    ownerId: string;
    packages: readonly AdvisoryPackageQuery[];
    requested?: boolean;
  }): Promise<AdvisoryQueryResult> {
    const enabled = isLiveAdvisoriesEnabled(this.env) && input.requested !== false;
    if (!enabled) {
      return {
        status: 'disabled',
        advisories: [],
        meta: {
          provider: 'osv.dev',
          queriedPackages: 0,
          cacheHits: 0,
          fetchedAdvisories: 0,
          error: null,
        },
      };
    }

    const bounded = input.packages.slice(0, this.maxBatchSize);
    if (bounded.length === 0) {
      return {
        status: 'queried',
        advisories: [],
        meta: {
          provider: 'osv.dev',
          queriedPackages: 0,
          cacheHits: 0,
          fetchedAdvisories: 0,
          error: null,
        },
      };
    }

    const now = this.nowMs();
    const collected: DependencyAdvisory[] = [];
    const misses: Array<{ query: AdvisoryPackageQuery; cacheKey: string }> = [];
    let cacheHits = 0;

    for (const q of bounded) {
      const cacheKey = `${q.ecosystem}:${q.name}@${q.version ?? ''}`;
      const hit = this.cache.get(cacheKey);
      if (hit && hit.expiresAt > now) {
        cacheHits += 1;
        for (const a of hit.advisories) collected.push(a);
      } else {
        misses.push({ query: q, cacheKey });
      }
    }

    if (misses.length === 0) {
      return {
        status: 'queried',
        advisories: collected,
        meta: {
          provider: 'osv.dev',
          queriedPackages: bounded.length,
          cacheHits,
          fetchedAdvisories: collected.length,
          error: null,
        },
      };
    }

    if (!this.checkRateLimit(input.ownerId, now)) {
      return {
        status: 'rate_limited',
        advisories: collected,
        meta: {
          provider: 'osv.dev',
          queriedPackages: bounded.length,
          cacheHits,
          fetchedAdvisories: collected.length,
          error: `Live advisory rate limit reached (${this.rateLimitMaxPerMinute} requests/min); using cached/offline results.`,
        },
      };
    }

    try {
      const payload = {
        queries: misses.map(({ query }) => ({
          package: {
            ecosystem: query.ecosystem,
            name: query.name,
          },
          ...(query.version ? { version: query.version } : {}),
        })),
      };
      const raw = (await this.fetchJsonWithTimeout(OSV_QUERY_BATCH_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
      })) as { results?: Array<{ vulns?: Array<{ id?: string }> }> };

      if (!raw || !Array.isArray(raw.results)) {
        throw new Error('OSV.dev returned an unexpected querybatch payload.');
      }

      let detailFetchBudget = this.maxDetailFetches;
      for (let i = 0; i < misses.length; i++) {
        const miss = misses[i]!;
        const entry = raw.results[i];
        const vulns = Array.isArray(entry?.vulns) ? entry!.vulns! : [];
        const pkgAdvisories: DependencyAdvisory[] = [];

        for (const v of vulns.slice(0, 10)) {
          const id = typeof v?.id === 'string' ? v.id.trim() : '';
          if (!SAFE_VULN_ID_RE.test(id)) continue;

          let detail: { severity: DependencyRiskLevel; summary: string; affected?: unknown } | null = null;
          if (detailFetchBudget > 0) {
            detailFetchBudget -= 1;
            detail = await this.fetchVulnDetails(id, now);
          }

          const adv: DependencyAdvisory = {
            packageName: miss.query.name,
            id,
            severity: detail?.severity ?? 'HIGH',
            summary: detail?.summary ?? `Advisory ${id} matched via OSV.dev (details not fetched).`,
            fixedVersion: detail ? extractFixedVersion(detail.affected, miss.query.name) : undefined,
          };
          pkgAdvisories.push(adv);
          collected.push(adv);
        }

        this.setCache(miss.cacheKey, pkgAdvisories, now);
      }

      return {
        status: 'queried',
        advisories: collected,
        meta: {
          provider: 'osv.dev',
          queriedPackages: bounded.length,
          cacheHits,
          fetchedAdvisories: collected.length,
          error: null,
        },
      };
    } catch (err) {
      const message =
        err instanceof Error
          ? err.name === 'AbortError'
            ? `OSV.dev request timed out after ${this.timeoutMs}ms.`
            : err.message
          : 'OSV.dev advisory lookup failed.';
      return {
        status: 'unavailable',
        advisories: collected,
        meta: {
          provider: 'osv.dev',
          queriedPackages: bounded.length,
          cacheHits,
          fetchedAdvisories: collected.length,
          error: String(redactForPersistence(message)).slice(0, 200),
        },
      };
    }
  }
}

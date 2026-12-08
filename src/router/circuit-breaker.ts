import type { RequestLogRecord } from "@/db/database";

export type CircuitStatus = "closed" | "open" | "half-open";

export interface ProviderHealthSnapshot {
  providerId: string;
  status: CircuitStatus;
  consecutiveFailures: number;
  totalRequests: number;
  totalErrors: number;
  avgLatencyMs: number;
  resetAt: string | null;
  lastError: string | null;
  lastSuccessAt: string | null;
}

export interface CandidateHealthStats {
  providerStatus: CircuitStatus;
  modelStatus: CircuitStatus;
  ewmaSuccess: number;
  ewmaLatencyMs: number;
  sampleCount: number;
  consecutiveFailures: number;
  lastUsedAt: number | null;
}

interface BreakerEntry {
  status: CircuitStatus;
  consecutiveFailures: number;
  openedAt: number | null;
  resetAt: number | null;
  lastError: string | null;
  totalRequests: number;
  totalErrors: number;
  avgLatencyMs: number;
  ewmaSuccess: number;
  lastSuccessAt: string | null;
  lastUpdatedAt: number | null;
}

interface ModelHealthEntry {
  providerId: string;
  modelId: string;
  status: CircuitStatus;
  consecutiveFailures: number;
  resetAt: number | null;
  ewmaSuccess: number;
  ewmaLatencyMs: number;
  sampleCount: number;
  lastUpdatedAt: number | null;
}

export interface FailureOptions {
  modelId?: string;
  code?: string;
  immediateTrip?: boolean;
  retryAfterMs?: number;
  latencyMs?: number;
}

const LONG_COOLDOWN_MS = 15 * 60 * 1000; // 15 min for 401/402/404 paid or broken keys/models
const RATE_LIMIT_DEFAULT_MS = 60 * 1000; // 60s default cooldown for 429 rate limits
const HYDRATION_WINDOW_MS = 30 * 60 * 1000; // Only hydrate recent 30m logs for cooldown state

export class ProviderCircuitBreaker {
  private readonly entries = new Map<string, BreakerEntry>();
  private readonly modelEntries = new Map<string, ModelHealthEntry>();

  constructor(
    private readonly threshold: number,
    private readonly defaultResetMs: number,
  ) {}

  private getOrCreate(providerId: string): BreakerEntry {
    let entry = this.entries.get(providerId);
    if (!entry) {
      entry = {
        status: "closed",
        consecutiveFailures: 0,
        openedAt: null,
        resetAt: null,
        lastError: null,
        totalRequests: 0,
        totalErrors: 0,
        avgLatencyMs: 0,
        ewmaSuccess: 1,
        lastSuccessAt: null,
        lastUpdatedAt: null,
      };
      this.entries.set(providerId, entry);
    }
    return entry;
  }

  private getOrCreateModel(providerId: string, modelId: string): ModelHealthEntry {
    const key = `${providerId}:${modelId}`;
    let entry = this.modelEntries.get(key);
    if (!entry) {
      entry = {
        providerId,
        modelId,
        status: "closed",
        consecutiveFailures: 0,
        resetAt: null,
        ewmaSuccess: 1,
        ewmaLatencyMs: 0,
        sampleCount: 0,
        lastUpdatedAt: null,
      };
      this.modelEntries.set(key, entry);
    }
    return entry;
  }

  private refreshStatus(entry: { status: CircuitStatus; resetAt: number | null }, now: number): CircuitStatus {
    if (entry.status === "open" && entry.resetAt !== null && now >= entry.resetAt) {
      entry.status = "half-open";
    }
    return entry.status;
  }

  canAttempt(providerId: string, modelId?: string): boolean {
    const now = Date.now();
    const providerEntry = this.getOrCreate(providerId);
    const providerStatus = this.refreshStatus(providerEntry, now);
    if (providerStatus === "open") return false;

    if (modelId) {
      const modelEntry = this.getOrCreateModel(providerId, modelId);
      const modelStatus = this.refreshStatus(modelEntry, now);
      if (modelStatus === "open") return false;
    }

    return true;
  }

  recordSuccess(providerId: string, latencyMs: number, modelId?: string, timestampMs = Date.now()): void {
    const entry = this.getOrCreate(providerId);
    entry.status = "closed";
    entry.consecutiveFailures = 0;
    entry.openedAt = null;
    entry.resetAt = null;
    entry.lastError = null;
    entry.totalRequests += 1;
    entry.ewmaSuccess = 0.25 * 1 + 0.75 * entry.ewmaSuccess;
    entry.avgLatencyMs =
      entry.avgLatencyMs === 0 ? latencyMs : Math.round(0.25 * latencyMs + 0.75 * entry.avgLatencyMs);
    entry.lastSuccessAt = new Date(timestampMs).toISOString();
    entry.lastUpdatedAt = timestampMs;

    if (modelId) {
      const m = this.getOrCreateModel(providerId, modelId);
      m.status = "closed";
      m.consecutiveFailures = 0;
      m.resetAt = null;
      m.sampleCount += 1;
      m.ewmaSuccess = 0.25 * 1 + 0.75 * m.ewmaSuccess;
      m.ewmaLatencyMs =
        m.ewmaLatencyMs === 0 ? latencyMs : Math.round(0.25 * latencyMs + 0.75 * m.ewmaLatencyMs);
      m.lastUpdatedAt = timestampMs;
    }
  }

  recordFailure(providerId: string, reason: string, opts?: FailureOptions, timestampMs = Date.now()): void {
    const code = opts?.code ?? "UPSTREAM_ERROR";

    // Context too long is prompt-size specific, not a provider outage — do not poison health/circuit.
    if (code === "CONTEXT_TOO_LONG") {
      return;
    }

    const entry = this.getOrCreate(providerId);
    entry.totalRequests += 1;
    entry.totalErrors += 1;
    entry.consecutiveFailures += 1;
    entry.lastError = reason;
    entry.lastUpdatedAt = timestampMs;

    const isBillingOrAuth = code === "PAYMENT_REQUIRED" || code === "INVALID_API_KEY";
    const isModelMissing = code === "MODEL_NOT_FOUND" || code === "BAD_REQUEST";
    const isRateLimited = code === "RATE_LIMITED";

    // Penalize provider EWMA success (lighter penalty if only a single model 404'd)
    const providerOutcomeWeight = isModelMissing ? 0.5 : 0;
    entry.ewmaSuccess = 0.25 * providerOutcomeWeight + 0.75 * entry.ewmaSuccess;

    if (opts?.modelId) {
      const m = this.getOrCreateModel(providerId, opts.modelId);
      m.consecutiveFailures += 1;
      m.sampleCount += 1;
      m.ewmaSuccess = 0.3 * 0 + 0.7 * m.ewmaSuccess;
      m.lastUpdatedAt = timestampMs;

      if (opts.latencyMs !== undefined && opts.latencyMs > 0) {
        // Blend failed latency upward so slow/timing-out models sink naturally
        const effectiveFailLatency = code === "TIMEOUT" ? Math.max(opts.latencyMs, 20_000) : opts.latencyMs;
        m.ewmaLatencyMs =
          m.ewmaLatencyMs === 0
            ? effectiveFailLatency
            : Math.round(0.25 * effectiveFailLatency + 0.75 * m.ewmaLatencyMs);
      }

      if (isBillingOrAuth || isModelMissing) {
        m.status = "open";
        m.resetAt = timestampMs + LONG_COOLDOWN_MS;
      } else if (isRateLimited || opts?.immediateTrip) {
        const cooldown = Math.max(this.defaultResetMs, opts?.retryAfterMs ?? RATE_LIMIT_DEFAULT_MS);
        m.status = "open";
        m.resetAt = timestampMs + cooldown;
      } else if (m.status === "half-open" || m.consecutiveFailures >= this.threshold) {
        const cooldown = Math.max(this.defaultResetMs, opts?.retryAfterMs ?? 0);
        m.status = "open";
        m.resetAt = timestampMs + cooldown;
      }
    }

    // Provider-level circuit tripping:
    // - 401/403/402 immediately sidelines the entire provider for 15 min
    // - 429 on a model trips that model immediately, and trips provider if threshold reached or Retry-After provided without model isolation
    // - 404 MODEL_NOT_FOUND only sidelines that model unless consecutive failures reach threshold across models
    const shouldOpenProvider =
      isBillingOrAuth ||
      opts?.immediateTrip === true ||
      entry.status === "half-open" ||
      entry.consecutiveFailures >= this.threshold;

    if (shouldOpenProvider) {
      let cooldown = Math.max(this.defaultResetMs, opts?.retryAfterMs ?? 0);
      if (isBillingOrAuth) {
        cooldown = Math.max(cooldown, LONG_COOLDOWN_MS);
      } else if (isRateLimited) {
        cooldown = Math.max(cooldown, opts?.retryAfterMs ?? RATE_LIMIT_DEFAULT_MS);
      }
      entry.status = "open";
      entry.openedAt = timestampMs;
      entry.resetAt = timestampMs + cooldown;
    }
  }

  /**
   * Restores recent latency/success stats & active cooldowns from SQLite request_logs
   * so container restarts on Megham do not forget which providers were fast or failing (402/429).
   */
  hydrateFromLogs(logs: RequestLogRecord[]): void {
    const now = Date.now();
    // Replay oldest -> newest so EWMA & consecutive failure state match chronological order
    const chronological = [...logs].sort((a, b) => a.id - b.id);

    for (const log of chronological) {
      const ts = Date.parse(log.createdAt);
      const logTime = Number.isNaN(ts) ? now : ts;
      const ageMs = now - logTime;

      if (log.success) {
        this.recordSuccess(log.providerId, log.latencyMs, log.modelId, logTime);
      } else {
        // Only trip active open circuits if the failure happened recently enough that cooldown hasn't expired
        this.recordFailure(
          log.providerId,
          log.errorMessage ?? log.errorCode ?? "Recent failure",
          {
            modelId: log.modelId,
            code: log.errorCode ?? undefined,
            latencyMs: log.latencyMs,
          },
          logTime,
        );
      }

      // If this log is older than the hydration window, ensure any stale open circuit is expired cleanly
      if (ageMs > HYDRATION_WINDOW_MS) {
        const entry = this.entries.get(log.providerId);
        if (entry && entry.resetAt !== null && entry.resetAt <= now) {
          this.refreshStatus(entry, now);
        }
      }
    }

    // Normalize any open circuits whose reset window already elapsed before startup
    for (const entry of this.entries.values()) {
      this.refreshStatus(entry, now);
    }
    for (const m of this.modelEntries.values()) {
      this.refreshStatus(m, now);
    }
  }

  getCandidateStats(providerId: string, modelId: string): CandidateHealthStats {
    const now = Date.now();
    const providerEntry = this.getOrCreate(providerId);
    const providerStatus = this.refreshStatus(providerEntry, now);
    const modelEntry = this.modelEntries.get(`${providerId}:${modelId}`);

    const modelStatus = modelEntry ? this.refreshStatus(modelEntry, now) : "closed";

    // Time-decay recovery for stale failures when provider hasn't been tried recently
    let ewmaSuccess = modelEntry ? modelEntry.ewmaSuccess : providerEntry.ewmaSuccess;
    const lastUpdated = modelEntry?.lastUpdatedAt ?? providerEntry.lastUpdatedAt;
    if (lastUpdated !== null && ewmaSuccess < 1) {
      const idleMins = Math.max(0, (now - lastUpdated) / 60_000);
      if (idleMins > 2) {
        const healFactor = Math.min(0.6, idleMins * 0.03);
        ewmaSuccess = ewmaSuccess + (1 - ewmaSuccess) * healFactor;
      }
    }

    return {
      providerStatus,
      modelStatus,
      ewmaSuccess,
      ewmaLatencyMs: modelEntry?.ewmaLatencyMs || providerEntry.avgLatencyMs,
      sampleCount: modelEntry?.sampleCount ?? providerEntry.totalRequests,
      consecutiveFailures: Math.max(
        providerEntry.consecutiveFailures,
        modelEntry?.consecutiveFailures ?? 0,
      ),
      lastUsedAt: lastUpdated,
    };
  }

  reset(providerId: string): void {
    const entry = this.getOrCreate(providerId);
    entry.status = "closed";
    entry.consecutiveFailures = 0;
    entry.openedAt = null;
    entry.resetAt = null;
    entry.lastError = null;
    entry.ewmaSuccess = 1;

    for (const [key, m] of this.modelEntries.entries()) {
      if (m.providerId === providerId || key.startsWith(`${providerId}:`)) {
        m.status = "closed";
        m.consecutiveFailures = 0;
        m.resetAt = null;
        m.ewmaSuccess = 1;
      }
    }
  }

  getSnapshot(providerId: string): ProviderHealthSnapshot {
    const entry = this.getOrCreate(providerId);
    const status = this.refreshStatus(entry, Date.now());
    return {
      providerId,
      status,
      consecutiveFailures: entry.consecutiveFailures,
      totalRequests: entry.totalRequests,
      totalErrors: entry.totalErrors,
      avgLatencyMs: entry.avgLatencyMs,
      resetAt: entry.resetAt ? new Date(entry.resetAt).toISOString() : null,
      lastError: entry.lastError,
      lastSuccessAt: entry.lastSuccessAt,
    };
  }
}

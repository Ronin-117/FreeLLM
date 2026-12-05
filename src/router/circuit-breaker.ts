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

interface BreakerEntry {
  status: CircuitStatus;
  consecutiveFailures: number;
  openedAt: number | null;
  resetAt: number | null;
  lastError: string | null;
  totalRequests: number;
  totalErrors: number;
  avgLatencyMs: number;
  lastSuccessAt: string | null;
}

export class ProviderCircuitBreaker {
  private readonly entries = new Map<string, BreakerEntry>();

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
        lastSuccessAt: null,
      };
      this.entries.set(providerId, entry);
    }
    return entry;
  }

  canAttempt(providerId: string): boolean {
    const entry = this.getOrCreate(providerId);
    if (entry.status === "closed") return true;
    if (entry.status === "open" && entry.resetAt !== null && Date.now() >= entry.resetAt) {
      entry.status = "half-open";
      return true;
    }
    return entry.status === "half-open";
  }

  recordSuccess(providerId: string, latencyMs: number): void {
    const entry = this.getOrCreate(providerId);
    entry.status = "closed";
    entry.consecutiveFailures = 0;
    entry.openedAt = null;
    entry.resetAt = null;
    entry.lastError = null;
    entry.totalRequests += 1;
    entry.avgLatencyMs =
      entry.avgLatencyMs === 0
        ? latencyMs
        : Math.round(0.2 * latencyMs + 0.8 * entry.avgLatencyMs);
    entry.lastSuccessAt = new Date().toISOString();
  }

  recordFailure(
    providerId: string,
    reason: string,
    opts?: { immediateTrip?: boolean; retryAfterMs?: number },
  ): void {
    const entry = this.getOrCreate(providerId);
    entry.totalRequests += 1;
    entry.totalErrors += 1;
    entry.consecutiveFailures += 1;
    entry.lastError = reason;

    const shouldOpen =
      opts?.immediateTrip === true ||
      entry.status === "half-open" ||
      entry.consecutiveFailures >= this.threshold;

    if (shouldOpen) {
      const now = Date.now();
      const cooldown = Math.max(this.defaultResetMs, opts?.retryAfterMs ?? 0);
      entry.status = "open";
      entry.openedAt = now;
      entry.resetAt = now + cooldown;
    }
  }

  reset(providerId: string): void {
    const entry = this.getOrCreate(providerId);
    entry.status = "closed";
    entry.consecutiveFailures = 0;
    entry.openedAt = null;
    entry.resetAt = null;
    entry.lastError = null;
  }

  getSnapshot(providerId: string): ProviderHealthSnapshot {
    const entry = this.getOrCreate(providerId);
    // Refresh half-open transition if reset window elapsed
    if (entry.status === "open" && entry.resetAt !== null && Date.now() >= entry.resetAt) {
      entry.status = "half-open";
    }
    return {
      providerId,
      status: entry.status,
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

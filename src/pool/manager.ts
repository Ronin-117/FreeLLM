/**
 * src/pool/manager.ts
 *
 * PoolManager — the component that owns all credential pools and
 * implements the borrow/return pattern for credentials.
 *
 * This is the glue between:
 *   - The routing engine (which picks a credential)
 *   - The circuit breakers (which track credential health)
 *   - The stats (which track load and latency)
 *   - The adapters (which use the credential)
 *
 * Lifecycle of one request:
 * ──────────────────────────
 *   1. pool.acquire("gemini")        → returns a healthy credential
 *   2. adapter.chat(request, cred)   → uses the credential
 *   3. pool.release(credId, result)  → updates stats + circuit breaker
 *
 * Stats are kept in memory (Map) and updated on every acquire/release.
 * This avoids a DB read/write on the hot path of every request.
 * Stats are periodically flushed to the DB by a background job (Sprint 4).
 *
 * MNC practice: Separate the hot path from the persistence path.
 * In-memory stats for speed + periodic flush for durability.
 * This is the same pattern Redis uses: operate in memory, persist async.
 */

import { RoutingError } from "@/types";
import type {
  PoolManager,
  AccountCredential,
  CredentialStats,
  RequestResult,
} from "@/types";
import { CircuitBreaker } from "./circuit-breaker";
import { RoutingEngine } from "@/router/engine";
import { createStrategy } from "@/router/strategies";
import type { NormalizedRequest } from "@/types";
import type { RoutingStrategyName } from "@/types";
import type { Logger } from "@/observability/logger";

interface PoolManagerConfig {
  defaultStrategy: RoutingStrategyName;
  circuitBreakerThreshold: number;
  circuitBreakerResetMs: number;
}

export class CredentialPoolManager implements PoolManager {
  // providerId → credentials array
  private readonly pools = new Map<string, AccountCredential[]>();

  // credentialId → live runtime stats
  private readonly stats = new Map<string, CredentialStats>();

  // credentialId → circuit breaker instance
  private readonly breakers = new Map<string, CircuitBreaker>();

  // providerId → routing engine (one per provider, can have different strategies)
  private readonly engines = new Map<string, RoutingEngine>();

  constructor(
    private readonly config: PoolManagerConfig,
    private readonly logger: Logger,
  ) {}

  // ── PoolManager interface ─────────────────────────────────────────────────

  async acquire(providerId: string): Promise<AccountCredential> {
    const credentials = this.pools.get(providerId) ?? [];

    if (credentials.length === 0) {
      throw new RoutingError(
        "NO_PROVIDERS_CONFIGURED",
        `No credentials configured for provider '${providerId}'. ` +
          "Add credentials via the admin UI or environment variables.",
      );
    }

    // Apply circuit breaker state to credentials before routing
    const credentialsWithBreakers = this.applyBreakerState(credentials);

    // Get or create the routing engine for this provider
    const engine = this.getEngine(providerId);

    // Route — engine filters + strategy selects
    const mockRequest: NormalizedRequest = {
      model: "",
      messages: [],
    };

    const decision = engine.route(
      providerId,
      credentialsWithBreakers,
      this.stats,
      mockRequest,
    );

    // Increment active request counter immediately
    this.incrementActive(decision.credential.id);

    this.logger.debug(
      {
        credentialId: decision.credential.id,
        providerId,
        strategy: decision.strategy,
        event: "credential_acquired",
      },
      "Credential acquired",
    );

    return decision.credential;
  }

  async release(credentialId: string, result: RequestResult): Promise<void> {
    const stats = this.getOrCreateStats(credentialId);
    const breaker = this.getOrCreateBreaker(credentialId);

    // Decrement in-flight counter
    stats.activeRequests = Math.max(0, stats.activeRequests - 1);
    stats.totalRequests++;

    if (result.success) {
      // Update latency with exponential moving average (EMA)
      // EMA smooths out spikes better than a simple average
      // α = 0.2 means recent samples have more weight
      const alpha = 0.2;
      stats.avgLatencyMs =
        stats.avgLatencyMs === 0
          ? result.latencyMs
          : alpha * result.latencyMs + (1 - alpha) * stats.avgLatencyMs;

      if (result.tokensUsed) {
        stats.tokensThisWindow += result.tokensUsed;
      }

      stats.lastSuccessAt = new Date();
      breaker.recordSuccess();

      this.logger.debug(
        { credentialId, latencyMs: result.latencyMs, event: "credential_released_ok" },
        "Credential released (success)",
      );
    } else {
      stats.totalErrors++;
      stats.lastFailureAt = new Date();
      breaker.recordFailure(result.error, result.shouldTrip);

      const newState = breaker.getState();
      if (newState.status === "open") {
        this.logger.warn(
          {
            credentialId,
            reason: result.error,
            event: "circuit_opened",
          },
          "Circuit breaker opened for credential",
        );
      }
    }

    // Write back updated stats
    this.stats.set(credentialId, stats);
  }

  getStats(credentialId: string): CredentialStats | undefined {
    return this.stats.get(credentialId);
  }

  async addCredential(credential: AccountCredential): Promise<void> {
    const pool = this.pools.get(credential.providerId) ?? [];

    // Prevent duplicates
    if (pool.some((c) => c.id === credential.id)) {
      return;
    }

    pool.push(credential);
    this.pools.set(credential.providerId, pool);

    // Pre-create stats and breaker
    this.getOrCreateStats(credential.id);
    this.getOrCreateBreaker(credential.id);

    this.logger.info(
      { credentialId: credential.id, providerId: credential.providerId, event: "credential_added" },
      "Credential added to pool",
    );
  }

  async removeCredential(credentialId: string): Promise<void> {
    for (const [providerId, pool] of this.pools) {
      const idx = pool.findIndex((c) => c.id === credentialId);
      if (idx !== -1) {
        pool.splice(idx, 1);
        this.pools.set(providerId, pool);
        this.stats.delete(credentialId);
        this.breakers.delete(credentialId);

        this.logger.info(
          { credentialId, providerId, event: "credential_removed" },
          "Credential removed from pool",
        );
        return;
      }
    }
  }

  // ── Additional methods for admin UI ───────────────────────────────────────

  /** Get all credentials for a provider (for admin UI display) */
  getCredentials(providerId: string): AccountCredential[] {
    return this.pools.get(providerId) ?? [];
  }

  /** Get all provider IDs that have at least one credential */
  getProviderIds(): string[] {
    return [...this.pools.keys()].filter(
      (id) => (this.pools.get(id)?.length ?? 0) > 0,
    );
  }

  /** Get the circuit breaker status for a credential */
  getBreakerStatus(credentialId: string) {
    return this.breakers.get(credentialId)?.getState();
  }

  /** Reset a credential's circuit breaker (admin UI action) */
  resetBreaker(credentialId: string): void {
    this.breakers.get(credentialId)?.reset();
    this.logger.info(
      { credentialId, event: "breaker_reset" },
      "Circuit breaker manually reset",
    );
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  /**
   * Returns credentials with their circuit breaker state applied.
   * The circuit breaker's state is the source of truth for circuitState —
   * it may have changed since the credential was last loaded from DB.
   */
  private applyBreakerState(credentials: AccountCredential[]): AccountCredential[] {
    return credentials.map((cred) => {
      const breakerState = this.getOrCreateBreaker(cred.id).getState();

      let circuitState: AccountCredential["circuitState"];
      switch (breakerState.status) {
        case "closed":
          circuitState = { status: "closed" };
          break;
        case "open":
          circuitState = {
            status: "open",
            openedAt: new Date(breakerState.openedAt),
            resetAt: new Date(breakerState.resetAt),
            reason: breakerState.reason,
          };
          break;
        case "half-open":
          circuitState = { status: "half-open", probeAllowedAt: new Date() };
          break;
      }

      return { ...cred, circuitState };
    });
  }

  private getEngine(providerId: string): RoutingEngine {
    const existing = this.engines.get(providerId);
    if (existing) return existing;

    const strategy = createStrategy(this.config.defaultStrategy);
    const engine = new RoutingEngine(strategy);
    this.engines.set(providerId, engine);
    return engine;
  }

  private getOrCreateStats(credentialId: string): CredentialStats {
    const existing = this.stats.get(credentialId);
    if (existing) return existing;

    const fresh: CredentialStats = {
      credentialId,
      activeRequests: 0,
      totalRequests: 0,
      totalErrors: 0,
      consecutiveFailures: 0,
      tokensThisWindow: 0,
      avgLatencyMs: 0,
      lastSuccessAt: null,
      lastFailureAt: null,
    };
    this.stats.set(credentialId, fresh);
    return fresh;
  }

  private getOrCreateBreaker(credentialId: string): CircuitBreaker {
    const existing = this.breakers.get(credentialId);
    if (existing) return existing;

    const breaker = new CircuitBreaker(credentialId, {
      threshold: this.config.circuitBreakerThreshold,
      resetMs: this.config.circuitBreakerResetMs,
    });
    this.breakers.set(credentialId, breaker);
    return breaker;
  }

  private incrementActive(credentialId: string): void {
    const stats = this.getOrCreateStats(credentialId);
    stats.activeRequests++;
    this.stats.set(credentialId, stats);
  }
}

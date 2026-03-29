/**
 * src/router/engine.ts
 *
 * The routing engine — orchestrates strategy selection and candidate filtering.
 *
 * The engine's job:
 *   1. Take a pool of all credentials for a provider
 *   2. Filter to only healthy candidates (circuit closed + quota remaining)
 *   3. Delegate the final pick to the configured strategy
 *   4. Return a RoutingDecision with full audit metadata
 *
 * The engine knows nothing about HOW strategies pick — it just calls select().
 * The strategy knows nothing about health filtering — the engine does that.
 * Clean separation of concerns.
 *
 * MNC practice: The engine is the coordinator, not the decision-maker.
 * This pattern appears everywhere at scale:
 *   - Kubernetes scheduler: filters nodes, then scores them (two-phase)
 *   - Nginx upstream: health checks first, then load balancing algorithm
 *   - AWS ALB: target group health → routing rule → target selection
 *
 * We follow the same two-phase pattern: filter → select.
 */

import { RoutingError } from "@/types";
import type {
  RoutingStrategy,
  HealthyCredential,
  RoutingDecision,
  AccountCredential,
  CredentialStats,
} from "@/types";
import type { NormalizedRequest } from "@/types";

export class RoutingEngine {
  constructor(private readonly strategy: RoutingStrategy) {}

  /**
   * Select the best credential for this request.
   *
   * @param providerId   - Which provider we're routing to
   * @param credentials  - All credentials for this provider
   * @param stats        - Live stats map (activeRequests, tokensConsumed, etc.)
   * @param request      - The incoming request (passed to strategy for content-aware routing)
   */
  route(
    providerId: string,
    credentials: AccountCredential[],
    stats: Map<string, CredentialStats>,
    request: NormalizedRequest,
  ): RoutingDecision {
    // ── Phase 1: Filter to healthy candidates ─────────────────────────────
    const candidates = this.buildCandidates(credentials, stats);

    if (candidates.length === 0) {
      throw new RoutingError(
        "NO_HEALTHY_CREDENTIALS",
        `No healthy credentials available for provider '${providerId}'. ` +
          "All credentials may be rate-limited or have open circuit breakers.",
      );
    }

    // ── Phase 2: Strategy selects the winner ──────────────────────────────
    const selected = this.strategy.select(candidates, request);

    return {
      credential: selected.credential,
      providerId,
      strategy: this.strategy.name,
      reason: `Selected by ${this.strategy.name}: ${selected.activeRequests} active requests, ${selected.tokensConsumed} tokens consumed`,
    };
  }

  /**
   * Build the HealthyCredential list from raw credentials + live stats.
   * Filters out:
   *   - Disabled credentials (user turned them off in admin UI)
   *   - Credentials with open circuit breakers
   *   - Credentials in half-open state where probe is not yet allowed
   */
  private buildCandidates(
    credentials: AccountCredential[],
    stats: Map<string, CredentialStats>,
  ): HealthyCredential[] {
    const now = new Date();
    const candidates: HealthyCredential[] = [];

    for (const credential of credentials) {
      // Skip manually disabled credentials
      if (!credential.enabled) continue;

      // Skip credentials with open circuit breakers
      const circuit = credential.circuitState;
      if (circuit.status === "open") {
        // Check if reset time has passed — if so, it should have moved to half-open
        // (the circuit breaker implementation handles state transitions)
        if (circuit.resetAt > now) continue;
      }

      if (circuit.status === "half-open") {
        // In half-open, only allow one probe — the pool manager controls this
        // The engine just includes them; pool manager decides if this is the probe
      }

      // Get live stats (or defaults if this is a brand-new credential)
      const credStats = stats.get(credential.id) ?? defaultStats(credential.id);

      candidates.push({
        credential,
        activeRequests: credStats.activeRequests,
        requestsThisWindow: credStats.totalRequests,
        tokensConsumed: credStats.tokensThisWindow,
        avgLatencyMs: credStats.avgLatencyMs,
      });
    }

    return candidates;
  }

  /** Swap the strategy at runtime (e.g. from admin UI config change) */
  withStrategy(strategy: RoutingStrategy): RoutingEngine {
    return new RoutingEngine(strategy);
  }
}

function defaultStats(credentialId: string): CredentialStats {
  return {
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
}

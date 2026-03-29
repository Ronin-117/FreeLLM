/**
 * src/types/routing.ts
 *
 * Routing interfaces — the Strategy pattern in pure TypeScript.
 *
 * The Strategy pattern:
 * ─────────────────────
 * Instead of a single routing function with a big if/else:
 *
 *   if (strategy === "round-robin") { ... }
 *   else if (strategy === "least-load") { ... }
 *   else if (strategy === "cost-aware") { ... }  ← grows forever
 *
 * We define a RoutingStrategy interface and let each algorithm
 * implement it independently. Adding a new strategy = one new file.
 * The router never changes.
 *
 * This is the Open/Closed Principle in action:
 *   Open for extension (add new strategies)
 *   Closed for modification (router code never changes)
 *
 * MNC practice: This is how Netflix's Ribbon load balancer works,
 * how AWS Route 53 routing policies work, how every serious
 * distributed system handles routing decisions.
 */

import type { AccountCredential } from "./credentials";
import type { NormalizedRequest } from "./openai";

// ── Core routing types ─────────────────────────────────────────────────────

/**
 * A credential that has passed health checks and has remaining quota.
 * The routing strategy only ever sees healthy candidates — filtering
 * happens before selection.
 */
export interface HealthyCredential {
  credential: AccountCredential;

  /** Current requests in flight for this credential */
  activeRequests: number;

  /** Total requests served by this credential in the current window */
  requestsThisWindow: number;

  /** Estimated tokens consumed this billing period */
  tokensConsumed: number;

  /** Average latency over the last N requests in milliseconds */
  avgLatencyMs: number;
}

/**
 * What the router returns after making a routing decision.
 * Wrapping in an object lets us add metadata without breaking callers.
 */
export interface RoutingDecision {
  credential: AccountCredential;
  providerId: string;

  /** Which strategy made this decision — logged for observability */
  strategy: string;

  /** Why this credential was chosen — logged for debugging */
  reason: string;
}

// ── The strategy interface ─────────────────────────────────────────────────

/**
 * RoutingStrategy — implement this to add a new routing algorithm.
 *
 * Each strategy receives:
 *   - candidates: the healthy credentials to choose from
 *   - request: the incoming request (for content-aware routing)
 *
 * And returns the single credential that should serve this request.
 *
 * Strategies must be deterministic given the same input state.
 * They must NOT have side effects (no incrementing counters here —
 * that's the pool manager's job after the decision is made).
 */
export interface RoutingStrategy {
  /** Machine-readable name used in logs and config */
  readonly name: string;

  /**
   * Select one credential from the healthy candidates.
   *
   * @throws RoutingError if no suitable candidate exists
   *   (e.g. all candidates are rate-limited for cost-aware strategy)
   */
  select(
    candidates: HealthyCredential[],
    request: NormalizedRequest,
  ): HealthyCredential;
}

// ── Routing errors ─────────────────────────────────────────────────────────

export class RoutingError extends Error {
  constructor(
    public readonly code: RoutingErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RoutingError";
  }
}

export type RoutingErrorCode =
  | "NO_HEALTHY_CREDENTIALS"  // all credentials are circuit-open or exhausted
  | "NO_PROVIDERS_CONFIGURED" // no providers have been set up at all
  | "MODEL_NOT_AVAILABLE"     // no provider has the requested model
  | "ALL_PROVIDERS_DOWN";     // every configured provider is unhealthy

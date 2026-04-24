/**
 * src/router/strategies/cost-aware.ts
 *
 * Cost-aware routing strategy — prioritises credentials with the most
 * remaining free-tier quota.
 *
 * How it works:
 *   credential[0]: 8,000 tokens consumed this month   ← most remaining
 *   credential[1]: 45,000 tokens consumed this month
 *   credential[2]: 92,000 tokens consumed this month  ← nearly exhausted
 *
 *   → Routes to credential[0] to preserve credentials with less headroom.
 *
 * Why this matters:
 * Most free tiers have monthly limits (e.g. Gemini: 1M tokens/month per key).
 * If you round-robin evenly, all keys hit their limit at the same time.
 * Cost-aware routing fills one key at a time — you always have fresh
 * keys available for burst traffic.
 *
 * Best for: Maximising the total number of requests you can serve
 *           before hitting any rate limits.
 *
 * Limitation: Concentrates load on fewer credentials — may cause
 *             rate limiting on the most-used credential. Use
 *             least-load for latency-sensitive workloads instead.
 */

import type { HealthyCredential, RoutingStrategy } from "@/types";
import type { NormalizedRequest } from "@/types";

export class CostAwareStrategy implements RoutingStrategy {
  readonly name = "cost-aware";

  select(candidates: HealthyCredential[], _request: NormalizedRequest): HealthyCredential {
    if (candidates.length === 0) {
      throw new Error("CostAwareStrategy: no candidates provided");
    }

    // Pick credential with least tokens consumed = most remaining quota
    // Tie-break by fewest active requests
    const sorted = [...candidates].sort((a, b) => {
      if (a.tokensConsumed !== b.tokensConsumed) {
        return a.tokensConsumed - b.tokensConsumed;
      }
      return a.activeRequests - b.activeRequests;
    });

    // biome-ignore lint/style/noNonNullAssertion: sorted is non-empty
    return sorted[0]!;
  }
}

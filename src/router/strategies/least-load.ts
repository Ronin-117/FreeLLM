/**
 * src/router/strategies/least-load.ts
 *
 * Least-load routing strategy — picks the credential with the
 * fewest currently active (in-flight) requests.
 *
 * How it works:
 *   credential[0]: 3 active requests
 *   credential[1]: 1 active request   ← selected
 *   credential[2]: 5 active requests
 *
 * Best for: Uneven workloads where some requests take much longer
 *           than others (e.g. long documents vs short prompts).
 *           Prevents one credential from becoming a bottleneck.
 *
 * Tie-breaking: When multiple credentials have the same load,
 * we pick the one with the lower average latency — faster first.
 *
 * This is stateless — it reads activeRequests from the candidates
 * which were populated by the pool manager before calling select().
 * No internal counter needed.
 *
 * MNC practice: Stateless strategies are simpler and safer.
 * The pool manager owns the state. Strategies just read it.
 * This means two instances of LeastLoadStrategy are identical —
 * no coordination needed between them.
 */

import type { RoutingStrategy, HealthyCredential } from "@/types";
import type { NormalizedRequest } from "@/types";

export class LeastLoadStrategy implements RoutingStrategy {
  readonly name = "least-load";

  select(candidates: HealthyCredential[], _request: NormalizedRequest): HealthyCredential {
    if (candidates.length === 0) {
      throw new Error("LeastLoadStrategy: no candidates provided");
    }

    // Sort by activeRequests ascending, break ties by avgLatencyMs ascending
    const sorted = [...candidates].sort((a, b) => {
      if (a.activeRequests !== b.activeRequests) {
        return a.activeRequests - b.activeRequests;
      }
      return a.avgLatencyMs - b.avgLatencyMs;
    });

    // biome-ignore lint/style/noNonNullAssertion: sorted is non-empty
    return sorted[0]!;
  }
}

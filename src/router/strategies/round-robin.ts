/**
 * src/router/strategies/round-robin.ts
 *
 * Round-robin routing strategy — distributes load evenly.
 *
 * How it works:
 *   Request 1 → credential[0]
 *   Request 2 → credential[1]
 *   Request 3 → credential[2]
 *   Request 4 → credential[0]  ← wraps around
 *
 * Best for: Even distribution when all credentials are equivalent.
 * Limitation: Doesn't account for current load or credential health
 *             beyond what the pool manager already filtered out.
 *
 * The counter is per-strategy-instance, not global. This means if you
 * have two providers each with round-robin, they count independently.
 *
 * MNC practice: Stateful strategies use instance state, not module state.
 * Module-level variables (singletons) are hidden global state — they
 * make tests interfere with each other and create subtle bugs.
 * Instance state is explicit, injectable, and resettable in tests.
 */

import type { HealthyCredential, RoutingStrategy } from "@/types";
import type { NormalizedRequest } from "@/types";

export class RoundRobinStrategy implements RoutingStrategy {
  readonly name = "round-robin";

  // Instance-level counter — not a module singleton
  private counter = 0;

  select(candidates: HealthyCredential[], _request: NormalizedRequest): HealthyCredential {
    if (candidates.length === 0) {
      throw new Error("RoundRobinStrategy: no candidates provided");
    }

    // Modulo wraps the counter back to 0 when it reaches the end
    const index = this.counter % candidates.length;
    this.counter++;

    // Safety: index is guaranteed valid by modulo
    // biome-ignore lint/style/noNonNullAssertion: index guaranteed by modulo
    return candidates[index]!;
  }

  /** Reset the counter — useful for testing */
  reset(): void {
    this.counter = 0;
  }
}

/**
 * src/router/strategies/index.ts
 *
 * Barrel export for all routing strategies.
 *
 * Also exports a factory function that creates the right strategy
 * from a config string — this is used by the app on startup to
 * instantiate the configured default strategy.
 *
 * MNC practice: Factory functions over switch statements at call sites.
 * Without this factory, every caller that needs a strategy would have
 * to write the same switch/if-else. Centralise the mapping here once.
 */

export { RoundRobinStrategy } from "./round-robin";
export { LeastLoadStrategy } from "./least-load";
export { CostAwareStrategy } from "./cost-aware";

import type { RoutingStrategy } from "@/types";
import type { RoutingStrategyName } from "@/types";
import { CostAwareStrategy } from "./cost-aware";
import { LeastLoadStrategy } from "./least-load";
import { RoundRobinStrategy } from "./round-robin";

/**
 * Create a strategy instance from a config name string.
 *
 * Usage:
 *   const strategy = createStrategy(config.defaultRoutingStrategy);
 *   const engine = new RoutingEngine(strategy);
 */
export function createStrategy(name: RoutingStrategyName): RoutingStrategy {
  switch (name) {
    case "round-robin":
      return new RoundRobinStrategy();
    case "least-load":
      return new LeastLoadStrategy();
    case "cost-aware":
      return new CostAwareStrategy();
    case "lowest-latency":
      // Falls back to least-load which uses avgLatencyMs as tiebreaker
      // A dedicated LowestLatencyStrategy arrives in a future sprint
      return new LeastLoadStrategy();
    default: {
      // Exhaustive check — TypeScript will error if a new strategy name
      // is added to RoutingStrategyName without being handled here
      const _exhaustive: never = name;
      throw new Error(`Unknown routing strategy: ${String(_exhaustive)}`);
    }
  }
}

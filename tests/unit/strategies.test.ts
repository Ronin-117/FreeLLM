/**
 * tests/unit/strategies.test.ts
 *
 * Unit tests for all three routing strategies.
 *
 * MNC practice: Test the contract, not the implementation.
 * We don't test internal state — we test observable behaviour:
 *   "given these candidates, does the strategy pick the right one?"
 *
 * Each strategy test follows the same pattern:
 *   Arrange: build a set of HealthyCredential candidates with known stats
 *   Act:     call strategy.select()
 *   Assert:  verify the correct candidate was chosen
 *
 * This makes tests readable as specifications:
 *   "least-load picks the credential with fewest active requests"
 *   "cost-aware picks the credential with least tokens consumed"
 */

import { describe, expect, test, beforeEach } from "bun:test";
import { RoundRobinStrategy } from "@/router/strategies/round-robin";
import { LeastLoadStrategy } from "@/router/strategies/least-load";
import { CostAwareStrategy } from "@/router/strategies/cost-aware";
import type { HealthyCredential, AccountCredential, NormalizedRequest } from "@/types";

// ── Test fixtures ──────────────────────────────────────────────────────────

function makeCredential(id: string): AccountCredential {
  return {
    id,
    providerId: "test-provider",
    label: `Credential ${id}`,
    keys: { kind: "generic", apiKey: `key-${id}` },
    circuitState: { status: "closed" },
    createdAt: new Date(),
    enabled: true,
  };
}

function makeCandidate(
  id: string,
  overrides: Partial<Omit<HealthyCredential, "credential">> = {},
): HealthyCredential {
  return {
    credential: makeCredential(id),
    activeRequests: 0,
    requestsThisWindow: 0,
    tokensConsumed: 0,
    avgLatencyMs: 100,
    ...overrides,
  };
}

const mockRequest: NormalizedRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Hello" }],
};

// ── RoundRobinStrategy ─────────────────────────────────────────────────────

describe("RoundRobinStrategy", () => {
  let strategy: RoundRobinStrategy;

  beforeEach(() => {
    strategy = new RoundRobinStrategy();
  });

  test("selects first candidate on first call", () => {
    const candidates = [makeCandidate("a"), makeCandidate("b"), makeCandidate("c")];
    const result = strategy.select(candidates, mockRequest);
    expect(result.credential.id).toBe("a");
  });

  test("rotates through candidates in order", () => {
    const candidates = [makeCandidate("a"), makeCandidate("b"), makeCandidate("c")];

    expect(strategy.select(candidates, mockRequest).credential.id).toBe("a");
    expect(strategy.select(candidates, mockRequest).credential.id).toBe("b");
    expect(strategy.select(candidates, mockRequest).credential.id).toBe("c");
  });

  test("wraps around to first after exhausting all candidates", () => {
    const candidates = [makeCandidate("a"), makeCandidate("b")];

    strategy.select(candidates, mockRequest); // a
    strategy.select(candidates, mockRequest); // b
    const result = strategy.select(candidates, mockRequest); // wraps to a
    expect(result.credential.id).toBe("a");
  });

  test("works with a single candidate", () => {
    const candidates = [makeCandidate("only")];
    expect(strategy.select(candidates, mockRequest).credential.id).toBe("only");
    expect(strategy.select(candidates, mockRequest).credential.id).toBe("only");
  });

  test("reset() restarts the counter", () => {
    const candidates = [makeCandidate("a"), makeCandidate("b")];
    strategy.select(candidates, mockRequest); // a
    strategy.select(candidates, mockRequest); // b
    strategy.reset();
    expect(strategy.select(candidates, mockRequest).credential.id).toBe("a");
  });

  test("throws when no candidates", () => {
    expect(() => strategy.select([], mockRequest)).toThrow();
  });
});

// ── LeastLoadStrategy ──────────────────────────────────────────────────────

describe("LeastLoadStrategy", () => {
  const strategy = new LeastLoadStrategy();

  test("picks credential with fewest active requests", () => {
    const candidates = [
      makeCandidate("busy", { activeRequests: 10 }),
      makeCandidate("idle", { activeRequests: 0 }),
      makeCandidate("medium", { activeRequests: 5 }),
    ];
    const result = strategy.select(candidates, mockRequest);
    expect(result.credential.id).toBe("idle");
  });

  test("breaks ties by lowest average latency", () => {
    const candidates = [
      makeCandidate("slow", { activeRequests: 2, avgLatencyMs: 500 }),
      makeCandidate("fast", { activeRequests: 2, avgLatencyMs: 100 }),
    ];
    const result = strategy.select(candidates, mockRequest);
    expect(result.credential.id).toBe("fast");
  });

  test("single candidate is always selected", () => {
    const candidates = [makeCandidate("only", { activeRequests: 99 })];
    expect(strategy.select(candidates, mockRequest).credential.id).toBe("only");
  });

  test("throws when no candidates", () => {
    expect(() => strategy.select([], mockRequest)).toThrow();
  });

  test("does not mutate the candidates array", () => {
    const candidates = [
      makeCandidate("a", { activeRequests: 5 }),
      makeCandidate("b", { activeRequests: 1 }),
    ];
    const original = [...candidates];
    strategy.select(candidates, mockRequest);
    expect(candidates[0]?.credential.id).toBe(original[0]?.credential.id);
    expect(candidates[1]?.credential.id).toBe(original[1]?.credential.id);
  });
});

// ── CostAwareStrategy ──────────────────────────────────────────────────────

describe("CostAwareStrategy", () => {
  const strategy = new CostAwareStrategy();

  test("picks credential with fewest tokens consumed", () => {
    const candidates = [
      makeCandidate("heavy-user", { tokensConsumed: 90_000 }),
      makeCandidate("light-user", { tokensConsumed: 1_000 }),
      makeCandidate("medium-user", { tokensConsumed: 45_000 }),
    ];
    const result = strategy.select(candidates, mockRequest);
    expect(result.credential.id).toBe("light-user");
  });

  test("breaks ties by fewest active requests", () => {
    const candidates = [
      makeCandidate("busy-fresh", { tokensConsumed: 0, activeRequests: 10 }),
      makeCandidate("idle-fresh", { tokensConsumed: 0, activeRequests: 0 }),
    ];
    const result = strategy.select(candidates, mockRequest);
    expect(result.credential.id).toBe("idle-fresh");
  });

  test("fresh credential (0 tokens) is always preferred", () => {
    const candidates = [
      makeCandidate("used", { tokensConsumed: 1 }),
      makeCandidate("fresh", { tokensConsumed: 0 }),
    ];
    expect(strategy.select(candidates, mockRequest).credential.id).toBe("fresh");
  });

  test("throws when no candidates", () => {
    expect(() => strategy.select([], mockRequest)).toThrow();
  });
});

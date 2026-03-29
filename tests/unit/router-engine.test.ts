/**
 * tests/unit/router-engine.test.ts
 *
 * Unit tests for the RoutingEngine.
 *
 * The engine has two responsibilities:
 *   1. Filter candidates (health, enabled flag, circuit state)
 *   2. Delegate selection to the strategy
 *
 * We test both independently:
 *   - Filtering: give the engine unhealthy credentials, verify they're excluded
 *   - Delegation: verify the engine passes candidates to the strategy correctly
 *
 * MNC practice: Test each responsibility separately.
 * If a test for filtering fails, you know filtering is broken.
 * If a test for delegation fails, you know delegation is broken.
 * Tests that verify multiple responsibilities at once give you
 * a red light but no direction on where to look.
 */

import { describe, expect, test } from "bun:test";
import { RoutingEngine } from "@/router/engine";
import { RoundRobinStrategy } from "@/router/strategies/round-robin";
import { RoutingError } from "@/types";
import type { AccountCredential, CredentialStats, NormalizedRequest } from "@/types";

// ── Fixtures ───────────────────────────────────────────────────────────────

const mockRequest: NormalizedRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "Hello" }],
};

function makeCredential(
  id: string,
  overrides: Partial<AccountCredential> = {},
): AccountCredential {
  return {
    id,
    providerId: "test-provider",
    label: `Credential ${id}`,
    keys: { kind: "generic", apiKey: `key-${id}` },
    circuitState: { status: "closed" },
    createdAt: new Date(),
    enabled: true,
    ...overrides,
  };
}

function makeStats(credentialId: string, overrides: Partial<CredentialStats> = {}): CredentialStats {
  return {
    credentialId,
    activeRequests: 0,
    totalRequests: 0,
    totalErrors: 0,
    consecutiveFailures: 0,
    tokensThisWindow: 0,
    avgLatencyMs: 100,
    lastSuccessAt: null,
    lastFailureAt: null,
    ...overrides,
  };
}

function makeStatsMap(credentials: AccountCredential[]): Map<string, CredentialStats> {
  return new Map(credentials.map((c) => [c.id, makeStats(c.id)]));
}

// ── RoutingEngine — filtering ──────────────────────────────────────────────

describe("RoutingEngine — candidate filtering", () => {
  const engine = new RoutingEngine(new RoundRobinStrategy());

  test("routes to a healthy credential", () => {
    const credentials = [makeCredential("a")];
    const stats = makeStatsMap(credentials);
    const decision = engine.route("test-provider", credentials, stats, mockRequest);
    expect(decision.credential.id).toBe("a");
  });

  test("excludes disabled credentials", () => {
    const credentials = [
      makeCredential("disabled", { enabled: false }),
      makeCredential("active"),
    ];
    const stats = makeStatsMap(credentials);
    const decision = engine.route("test-provider", credentials, stats, mockRequest);
    expect(decision.credential.id).toBe("active");
  });

  test("excludes credentials with open circuit breaker", () => {
    const now = new Date();
    const future = new Date(now.getTime() + 30_000);
    const credentials = [
      makeCredential("tripped", {
        circuitState: {
          status: "open",
          openedAt: now,
          resetAt: future,
          reason: "5 consecutive failures",
        },
      }),
      makeCredential("healthy"),
    ];
    const stats = makeStatsMap(credentials);
    const decision = engine.route("test-provider", credentials, stats, mockRequest);
    expect(decision.credential.id).toBe("healthy");
  });

  test("throws RoutingError when all credentials are disabled", () => {
    const credentials = [
      makeCredential("a", { enabled: false }),
      makeCredential("b", { enabled: false }),
    ];
    const stats = makeStatsMap(credentials);
    expect(() =>
      engine.route("test-provider", credentials, stats, mockRequest),
    ).toThrow(RoutingError);
  });

  test("throws RoutingError when all circuits are open", () => {
    const future = new Date(Date.now() + 30_000);
    const credentials = [
      makeCredential("a", {
        circuitState: { status: "open", openedAt: new Date(), resetAt: future, reason: "failed" },
      }),
    ];
    const stats = makeStatsMap(credentials);
    expect(() =>
      engine.route("test-provider", credentials, stats, mockRequest),
    ).toThrow(RoutingError);
  });

  test("throws with NO_HEALTHY_CREDENTIALS code", () => {
    const credentials = [makeCredential("a", { enabled: false })];
    const stats = makeStatsMap(credentials);
    try {
      engine.route("test-provider", credentials, stats, mockRequest);
      expect(true).toBe(false); // should not reach here
    } catch (err) {
      expect(err).toBeInstanceOf(RoutingError);
      expect((err as RoutingError).code).toBe("NO_HEALTHY_CREDENTIALS");
    }
  });

  test("includes half-open circuit credentials as candidates", () => {
    const credentials = [
      makeCredential("half-open", {
        circuitState: {
          status: "half-open",
          probeAllowedAt: new Date(),
        },
      }),
    ];
    const stats = makeStatsMap(credentials);
    // Should NOT throw — half-open credentials are included
    expect(() =>
      engine.route("test-provider", credentials, stats, mockRequest),
    ).not.toThrow();
  });
});

// ── RoutingEngine — decision metadata ─────────────────────────────────────

describe("RoutingEngine — routing decision metadata", () => {
  const engine = new RoutingEngine(new RoundRobinStrategy());

  test("decision includes providerId", () => {
    const credentials = [makeCredential("a")];
    const stats = makeStatsMap(credentials);
    const decision = engine.route("my-provider", credentials, stats, mockRequest);
    expect(decision.providerId).toBe("my-provider");
  });

  test("decision includes strategy name", () => {
    const credentials = [makeCredential("a")];
    const stats = makeStatsMap(credentials);
    const decision = engine.route("my-provider", credentials, stats, mockRequest);
    expect(decision.strategy).toBe("round-robin");
  });

  test("decision includes reason string", () => {
    const credentials = [makeCredential("a")];
    const stats = makeStatsMap(credentials);
    const decision = engine.route("my-provider", credentials, stats, mockRequest);
    expect(typeof decision.reason).toBe("string");
    expect(decision.reason.length).toBeGreaterThan(0);
  });

  test("withStrategy() returns new engine with different strategy", () => {
    const credentials = [makeCredential("a")];
    const stats = makeStatsMap(credentials);

    const roundRobin = new RoundRobinStrategy();
    const engine1 = new RoutingEngine(roundRobin);
    const engine2 = engine1.withStrategy(new RoundRobinStrategy());

    // Both should work
    expect(() => engine1.route("p", credentials, stats, mockRequest)).not.toThrow();
    expect(() => engine2.route("p", credentials, stats, mockRequest)).not.toThrow();

    // They are different instances
    expect(engine1).not.toBe(engine2);
  });
});

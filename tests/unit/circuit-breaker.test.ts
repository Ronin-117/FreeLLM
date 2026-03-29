/**
 * tests/unit/circuit-breaker.test.ts
 *
 * Unit tests for the CircuitBreaker.
 *
 * The circuit breaker has precise state machine behaviour —
 * every transition must be tested explicitly.
 *
 * Test structure mirrors the state machine:
 *   CLOSED → (N failures) → OPEN → (timeout) → HALF_OPEN → (probe) → CLOSED or OPEN
 *
 * MNC practice: Test state machines exhaustively.
 * A circuit breaker with even one untested transition is a production
 * incident waiting to happen. These tests are the specification.
 */

import { describe, expect, test } from "bun:test";
import { CircuitBreaker } from "@/pool/circuit-breaker";

function makeBreaker(threshold = 3, resetMs = 100) {
  return new CircuitBreaker("test-credential", { threshold, resetMs });
}

// ── Initial state ──────────────────────────────────────────────────────────

describe("CircuitBreaker — initial state", () => {
  test("starts in CLOSED state", () => {
    const b = makeBreaker();
    expect(b.status).toBe("closed");
  });

  test("allows requests when closed", () => {
    expect(makeBreaker().isAllowed()).toBe(true);
  });

  test("failure count starts at 0", () => {
    expect(makeBreaker().failureCount).toBe(0);
  });
});

// ── CLOSED state behaviour ─────────────────────────────────────────────────

describe("CircuitBreaker — CLOSED state", () => {
  test("success resets failure counter", () => {
    const b = makeBreaker(3);
    b.recordFailure("err");
    b.recordFailure("err");
    b.recordSuccess();
    expect(b.failureCount).toBe(0);
    expect(b.status).toBe("closed");
  });

  test("stays CLOSED below threshold", () => {
    const b = makeBreaker(3);
    b.recordFailure("err");
    b.recordFailure("err"); // 2 failures, threshold is 3
    expect(b.status).toBe("closed");
  });

  test("trips to OPEN at threshold", () => {
    const b = makeBreaker(3);
    b.recordFailure("err 1");
    b.recordFailure("err 2");
    b.recordFailure("err 3"); // threshold reached
    expect(b.status).toBe("open");
  });

  test("non-tripping failures do not count", () => {
    const b = makeBreaker(2);
    // CONTEXT_TOO_LONG is the client's fault — shouldn't trip the breaker
    b.recordFailure("context too long", false);
    b.recordFailure("context too long", false);
    b.recordFailure("context too long", false);
    expect(b.status).toBe("closed");
  });
});

// ── OPEN state behaviour ───────────────────────────────────────────────────

describe("CircuitBreaker — OPEN state", () => {
  test("blocks all requests when open", () => {
    const b = makeBreaker(1);
    b.recordFailure("err");
    expect(b.status).toBe("open");
    expect(b.isAllowed()).toBe(false);
  });

  test("state includes openedAt and resetAt", () => {
    const before = Date.now();
    const b = makeBreaker(1, 5000);
    b.recordFailure("err");
    const state = b.getState();
    expect(state.status).toBe("open");
    if (state.status === "open") {
      expect(state.openedAt).toBeGreaterThanOrEqual(before);
      expect(state.resetAt).toBeGreaterThanOrEqual(state.openedAt + 5000);
      expect(state.reason).toBe("err");
    }
  });

  test("transitions to HALF_OPEN after resetMs", async () => {
    const b = makeBreaker(1, 50); // 50ms reset
    b.recordFailure("err");
    expect(b.status).toBe("open");

    await new Promise((r) => setTimeout(r, 60)); // wait for reset

    expect(b.status).toBe("half-open");
    expect(b.isAllowed()).toBe(true);
  });
});

// ── HALF_OPEN state behaviour ──────────────────────────────────────────────

describe("CircuitBreaker — HALF_OPEN state", () => {
  async function getHalfOpenBreaker() {
    const b = makeBreaker(1, 50);
    b.recordFailure("initial failure");
    await new Promise((r) => setTimeout(r, 60));
    return b;
  }

  test("allows probe request", async () => {
    const b = await getHalfOpenBreaker();
    expect(b.status).toBe("half-open");
    expect(b.isAllowed()).toBe(true);
  });

  test("probe success → transitions to CLOSED", async () => {
    const b = await getHalfOpenBreaker();
    b.recordSuccess();
    expect(b.status).toBe("closed");
    expect(b.failureCount).toBe(0);
  });

  test("probe failure → transitions back to OPEN", async () => {
    const b = await getHalfOpenBreaker();
    b.recordFailure("probe failed");
    expect(b.status).toBe("open");
  });

  test("after probe failure, re-opens with new reset timer", async () => {
    const b = makeBreaker(1, 50);
    b.recordFailure("initial");
    await new Promise((r) => setTimeout(r, 60));
    expect(b.status).toBe("half-open");

    b.recordFailure("probe failed"); // Re-opens
    expect(b.status).toBe("open");
    expect(b.isAllowed()).toBe(false); // Blocked again
  });
});

// ── Manual reset ───────────────────────────────────────────────────────────

describe("CircuitBreaker — manual reset", () => {
  test("reset() closes an open breaker", () => {
    const b = makeBreaker(1);
    b.recordFailure("err");
    expect(b.status).toBe("open");

    b.reset();
    expect(b.status).toBe("closed");
    expect(b.isAllowed()).toBe(true);
  });

  test("reset() clears failure count", () => {
    const b = makeBreaker(5);
    b.recordFailure("err");
    b.recordFailure("err");
    b.reset();
    expect(b.failureCount).toBe(0);
  });
});

// ── Full lifecycle ─────────────────────────────────────────────────────────

describe("CircuitBreaker — full lifecycle", () => {
  test("complete CLOSED → OPEN → HALF_OPEN → CLOSED cycle", async () => {
    const b = makeBreaker(2, 50);

    // Normal operation
    b.recordSuccess();
    expect(b.status).toBe("closed");

    // Failures trip the breaker
    b.recordFailure("network error");
    b.recordFailure("network error");
    expect(b.status).toBe("open");
    expect(b.isAllowed()).toBe(false);

    // Wait for reset
    await new Promise((r) => setTimeout(r, 60));
    expect(b.status).toBe("half-open");
    expect(b.isAllowed()).toBe(true);

    // Probe succeeds — fully recovered
    b.recordSuccess();
    expect(b.status).toBe("closed");
    expect(b.isAllowed()).toBe(true);
    expect(b.failureCount).toBe(0);
  });
});

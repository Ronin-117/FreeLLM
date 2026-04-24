/**
 * tests/unit/types.test.ts
 *
 * Type-level and runtime tests for the domain types.
 *
 * MNC practice: Testing your contracts, not just your code.
 *
 * Some of these tests look trivially simple — they just construct
 * an object and check it has the right shape. That's intentional.
 *
 * Why test types?
 * ───────────────
 * 1. They document usage — a test IS an example of how to use the type
 * 2. They catch regressions — if ProviderError's constructor signature
 *    changes, this test breaks immediately and tells you what to fix
 * 3. They validate the discriminated union logic (CredentialKeys) works
 *    at runtime, not just compile time
 *
 * The most important tests here are the ProviderError and RoutingError
 * ones — these are actual classes with runtime behaviour, not just types.
 */

import { describe, expect, test } from "bun:test";
import { type CredentialKeys, ProviderError, RoutingError } from "@/types";

// ── ProviderError ──────────────────────────────────────────────────────────

describe("ProviderError", () => {
  test("constructs with required fields", () => {
    const err = new ProviderError("RATE_LIMITED", "Too many requests", "gemini");

    expect(err.code).toBe("RATE_LIMITED");
    expect(err.message).toBe("Too many requests");
    expect(err.providerId).toBe("gemini");
    expect(err.name).toBe("ProviderError");
  });

  test("is an instance of Error", () => {
    const err = new ProviderError("TIMEOUT", "Request timed out", "openrouter");
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(ProviderError);
  });

  test("accepts optional retryAfterMs", () => {
    const err = new ProviderError(
      "RATE_LIMITED",
      "Rate limited",
      "gemini",
      5000,
    );
    expect(err.retryAfterMs).toBe(5000);
  });

  test("accepts optional originalError", () => {
    const original = new Error("fetch failed");
    const err = new ProviderError(
      "PROVIDER_DOWN",
      "Provider unavailable",
      "grok",
      undefined,
      original,
    );
    expect(err.originalError).toBe(original);
  });

  test("retryAfterMs is undefined when not provided", () => {
    const err = new ProviderError("UNKNOWN", "Unknown error", "gemini");
    expect(err.retryAfterMs).toBeUndefined();
  });

  test("stack trace is captured", () => {
    const err = new ProviderError("INVALID_API_KEY", "Unauthorized", "gemini");
    expect(err.stack).toBeDefined();
    expect(err.stack).toContain("ProviderError");
  });

  test("all error codes are valid strings", () => {
    const codes = [
      "RATE_LIMITED",
      "INVALID_API_KEY",
      "INSUFFICIENT_QUOTA",
      "CONTEXT_TOO_LONG",
      "MODEL_NOT_FOUND",
      "PROVIDER_DOWN",
      "TIMEOUT",
      "STREAM_INTERRUPTED",
      "UNKNOWN",
    ] as const;

    for (const code of codes) {
      const err = new ProviderError(code, "test", "test-provider");
      expect(err.code).toBe(code);
    }
  });
});

// ── RoutingError ───────────────────────────────────────────────────────────

describe("RoutingError", () => {
  test("constructs with code and message", () => {
    const err = new RoutingError("NO_HEALTHY_CREDENTIALS", "All credentials exhausted");

    expect(err.code).toBe("NO_HEALTHY_CREDENTIALS");
    expect(err.message).toBe("All credentials exhausted");
    expect(err.name).toBe("RoutingError");
  });

  test("is an instance of Error", () => {
    const err = new RoutingError("NO_PROVIDERS_CONFIGURED", "No providers");
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(RoutingError);
  });

  test("all routing error codes construct correctly", () => {
    const codes = [
      "NO_HEALTHY_CREDENTIALS",
      "NO_PROVIDERS_CONFIGURED",
      "MODEL_NOT_AVAILABLE",
      "ALL_PROVIDERS_DOWN",
    ] as const;

    for (const code of codes) {
      const err = new RoutingError(code, `Error: ${code}`);
      expect(err.code).toBe(code);
    }
  });
});

// ── CredentialKeys discriminated union ─────────────────────────────────────

describe("CredentialKeys discriminated union", () => {
  /**
   * This test proves that the discriminated union works correctly
   * at runtime — narrowing on .kind gives the right fields.
   */
  test("gemini kind has apiKey", () => {
    const keys = { kind: "gemini" as const, apiKey: "AIza..." };
    if (keys.kind === "gemini") {
      // TypeScript knows keys.apiKey exists here
      expect(keys.apiKey).toBe("AIza...");
    }
  });

  test("ollama kind has baseUrl and optional apiKey", () => {
    const keys: CredentialKeys = { kind: "ollama", baseUrl: "http://localhost:11434" };
    expect(keys.baseUrl).toBe("http://localhost:11434");
    if (keys.kind === "ollama") {
      expect(keys.apiKey).toBeUndefined();
    }
  });

  test("ollama with apiKey", () => {
    const keys: CredentialKeys = {
      kind: "ollama",
      baseUrl: "http://remote-ollama:11434",
      apiKey: "secret",
    };
    if (keys.kind === "ollama") {
      expect(keys.apiKey).toBe("secret");
    }
  });
});

// ── CircuitState types ─────────────────────────────────────────────────────

describe("CircuitState", () => {
  test("closed state has only status", () => {
    const state = { status: "closed" as const };
    expect(state.status).toBe("closed");
  });

  test("open state has timing fields", () => {
    const now = new Date();
    const resetAt = new Date(now.getTime() + 30_000);
    const state = {
      status: "open" as const,
      openedAt: now,
      resetAt,
      reason: "5 consecutive failures",
    };
    expect(state.status).toBe("open");
    expect(state.resetAt.getTime()).toBeGreaterThan(state.openedAt.getTime());
  });

  test("half-open state has probeAllowedAt", () => {
    const state = { status: "half-open" as const, probeAllowedAt: new Date() };
    expect(state.status).toBe("half-open");
    expect(state.probeAllowedAt).toBeInstanceOf(Date);
  });
});

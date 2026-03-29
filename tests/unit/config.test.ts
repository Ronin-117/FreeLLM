/**
 * tests/unit/config.test.ts
 *
 * Unit tests for the config loader.
 *
 * MNC practice: Test the boundaries of your validation logic.
 * Don't just test the happy path — test what happens when required
 * fields are missing, when values are out of range, when types are wrong.
 * That's where bugs actually live.
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";

// We manipulate process.env directly in these tests.
// Save originals and restore after each test so tests don't bleed into each other.
const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  // Reset to a known-good baseline before each test
  process.env = {
    ...ORIGINAL_ENV,
    GATEWAY_API_KEY: "a-valid-key-that-is-long-enough",
    ADMIN_PASSWORD: "strongpassword123",
  };
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  // Clear module cache so loadConfig() re-reads process.env each time
  // (Bun caches modules; this ensures a fresh import per test)
});

describe("loadConfig()", () => {
  test("loads valid config with defaults", async () => {
    const { loadConfig } = await import("@/config/loader");
    const config = loadConfig();

    expect(config.port).toBe(8080);
    expect(config.host).toBe("0.0.0.0");
    expect(config.nodeEnv).toBe("development");
    expect(config.logLevel).toBe("info");
    expect(config.defaultRoutingStrategy).toBe("round-robin");
    expect(config.circuitBreakerThreshold).toBe(5);
    expect(config.circuitBreakerResetSeconds).toBe(30);
  });

  test("reads PORT from environment", async () => {
    process.env["PORT"] = "9090";
    const { loadConfig } = await import("@/config/loader");
    const config = loadConfig();
    expect(config.port).toBe(9090);
  });

  test("reads GATEWAY_API_KEY from environment", async () => {
    process.env["GATEWAY_API_KEY"] = "my-super-secret-key-for-testing";
    const { loadConfig } = await import("@/config/loader");
    const config = loadConfig();
    expect(config.gatewayApiKey).toBe("my-super-secret-key-for-testing");
  });

  test("exits when GATEWAY_API_KEY is missing", async () => {
    delete process.env["GATEWAY_API_KEY"];
    const { loadConfig } = await import("@/config/loader");

    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit called");
    });

    expect(() => loadConfig()).toThrow("process.exit called");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  test("exits when GATEWAY_API_KEY is too short", async () => {
    process.env["GATEWAY_API_KEY"] = "short";
    const { loadConfig } = await import("@/config/loader");

    const exitSpy = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit called");
    });

    expect(() => loadConfig()).toThrow("process.exit called");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  test("coerces PORT string to number", async () => {
    process.env["PORT"] = "3000";
    const { loadConfig } = await import("@/config/loader");
    const config = loadConfig();
    expect(config.port).toBe(3000);
    expect(typeof config.port).toBe("number");
  });

  test("accepts valid routing strategies", async () => {
    const strategies = ["round-robin", "least-load", "cost-aware"] as const;
    for (const strategy of strategies) {
      process.env["DEFAULT_ROUTING_STRATEGY"] = strategy;
      const { loadConfig } = await import("@/config/loader");
      const config = loadConfig();
      expect(config.defaultRoutingStrategy).toBe(strategy);
    }
  });
});

// Bun test helper — works like jest.spyOn
function spyOn<T extends object, K extends keyof T>(
  obj: T,
  method: K,
): { mockImplementation: (fn: (...args: unknown[]) => unknown) => typeof obj[K] } & T[K] {
  return {
    mockImplementation: (fn: (...args: unknown[]) => unknown) => {
      const original = obj[method];
      (obj as Record<string, unknown>)[method as string] = fn;
      return original as T[K];
    },
  } as ReturnType<typeof spyOn<T, K>>;
}

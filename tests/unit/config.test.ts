/**
 * tests/unit/config.test.ts
 *
 * Unit tests for the config loader.
 *
 * MNC practice: Test the boundaries of your validation logic.
 * Test missing fields, out-of-range values, wrong types.
 * That's where bugs actually live.
 *
 * Two important Bun-specific notes:
 *
 * 1. Module caching — Bun caches ES modules. Dynamic import() within a
 *    test still returns the cached module, so process.env changes after
 *    the first import don't affect subsequent calls. We work around this
 *    by importing loadConfig once at the top and calling it per test.
 *
 * 2. NODE_ENV=test — Bun sets NODE_ENV="test" automatically when running
 *    `bun test`. We account for this in the defaults assertion.
 */

import { describe, expect, test, beforeEach, afterEach, spyOn, mock } from "bun:test";
import { loadConfig } from "@/config/loader";

// Save original env once — restored after every test
const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  process.env = {
    ...ORIGINAL_ENV,
    NODE_ENV: "development",            // override bun test's NODE_ENV=test
    GATEWAY_API_KEY: "a-valid-key-that-is-long-enough",
    ADMIN_PASSWORD: "strongpassword123",
  };
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("loadConfig()", () => {
  test("loads valid config with defaults", () => {
    const config = loadConfig();

    expect(config.port).toBe(8080);
    expect(config.host).toBe("0.0.0.0");
    expect(config.nodeEnv).toBe("development");
    expect(config.logLevel).toBe("info");
    expect(config.defaultRoutingStrategy).toBe("round-robin");
    expect(config.circuitBreakerThreshold).toBe(5);
    expect(config.circuitBreakerResetSeconds).toBe(30);
  });

  test("reads PORT from environment", () => {
    process.env["PORT"] = "9090";
    const config = loadConfig();
    expect(config.port).toBe(9090);
  });

  test("reads GATEWAY_API_KEY from environment", () => {
    process.env["GATEWAY_API_KEY"] = "my-super-secret-key-for-testing";
    const config = loadConfig();
    expect(config.gatewayApiKey).toBe("my-super-secret-key-for-testing");
  });

  test("exits when GATEWAY_API_KEY is missing", () => {
    delete process.env["GATEWAY_API_KEY"];

    // Use Bun's built-in spyOn so toHaveBeenCalledWith works correctly
    const exitSpy = spyOn(process, "exit").mockImplementation(
      mock(() => { throw new Error("process.exit called"); }),
    );

    expect(() => loadConfig()).toThrow("process.exit called");
    expect(exitSpy).toHaveBeenCalledWith(1);

    exitSpy.mockRestore();
  });

  test("exits when GATEWAY_API_KEY is too short", () => {
    process.env["GATEWAY_API_KEY"] = "short";

    const exitSpy = spyOn(process, "exit").mockImplementation(
      mock(() => { throw new Error("process.exit called"); }),
    );

    expect(() => loadConfig()).toThrow("process.exit called");
    expect(exitSpy).toHaveBeenCalledWith(1);

    exitSpy.mockRestore();
  });

  test("coerces PORT string to number", () => {
    process.env["PORT"] = "3000";
    const config = loadConfig();
    expect(config.port).toBe(3000);
    expect(typeof config.port).toBe("number");
  });

  test("accepts valid routing strategies", () => {
    const strategies = ["round-robin", "least-load", "cost-aware"] as const;
    for (const strategy of strategies) {
      process.env["DEFAULT_ROUTING_STRATEGY"] = strategy;
      const config = loadConfig();
      expect(config.defaultRoutingStrategy).toBe(strategy);
    }
  });

  test("reads LOG_LEVEL from environment", () => {
    process.env["LOG_LEVEL"] = "debug";
    const config = loadConfig();
    expect(config.logLevel).toBe("debug");
  });

  test("reads DATABASE_URL from environment", () => {
    process.env["DATABASE_URL"] = "./custom/path.db";
    const config = loadConfig();
    expect(config.databaseUrl).toBe("./custom/path.db");
  });
});

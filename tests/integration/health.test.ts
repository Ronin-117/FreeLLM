/**
 * tests/integration/health.test.ts
 *
 * Integration test — spins up the actual Hono app and sends real HTTP requests.
 *
 * MNC practice: Integration tests vs unit tests
 * ─────────────────────────────────────────────
 * Unit tests: fast, isolated, test one function at a time
 * Integration tests: slower, test the full HTTP path end-to-end
 *
 * This test proves that:
 *   - The app boots without errors
 *   - The /health route returns the correct shape
 *   - The response is well-formed JSON
 *   - Status codes are correct
 *
 * It does NOT test business logic — that belongs in unit tests.
 */

import { describe, expect, test, beforeAll } from "bun:test";
import { createApp } from "@/gateway/app";
import { createLogger } from "@/observability/logger";
import type { Config } from "@/config/loader";

// Minimal test config — no real secrets needed for integration tests
const testConfig: Config = {
  port: 8081,
  host: "localhost",
  nodeEnv: "test",
  gatewayApiKey: "test-key-for-integration-tests-only",
  databaseUrl: ":memory:",
  logLevel: "error", // silence logs during tests
  adminEnabled: false,
  adminUsername: "admin",
  adminPassword: "testpassword",
  defaultRoutingStrategy: "round-robin",
  circuitBreakerThreshold: 5,
  circuitBreakerResetSeconds: 30,
};

let app: ReturnType<typeof createApp>;

beforeAll(() => {
  const logger = createLogger("error");
  app = createApp(testConfig, logger);
});

describe("GET /health", () => {
  test("returns 200", async () => {
    const req = new Request("http://localhost/health");
    const res = await app.fetch(req);
    expect(res.status).toBe(200);
  });

  test("returns JSON content-type", async () => {
    const req = new Request("http://localhost/health");
    const res = await app.fetch(req);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  test("returns correct shape", async () => {
    const req = new Request("http://localhost/health");
    const res = await app.fetch(req);
    const body = await res.json() as Record<string, unknown>;

    expect(body).toHaveProperty("status", "ok");
    expect(body).toHaveProperty("version");
    expect(body).toHaveProperty("env", "test");
  });
});

describe("unknown routes", () => {
  test("returns 404 for unknown path", async () => {
    const req = new Request("http://localhost/does-not-exist");
    const res = await app.fetch(req);
    expect(res.status).toBe(404);
  });
});

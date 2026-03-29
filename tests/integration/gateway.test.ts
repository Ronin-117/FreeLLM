/**
 * tests/integration/gateway.test.ts
 *
 * Full HTTP integration tests for the gateway.
 *
 * These tests spin up the real Hono app and send actual HTTP requests.
 * No mocking — the real middleware chain runs, real validation happens,
 * real auth checks fire.
 *
 * What we test here:
 *   - Auth middleware rejects missing/invalid keys
 *   - Validate middleware rejects malformed request bodies
 *   - Health endpoint is public (no auth)
 *   - Models endpoint lists available models
 *   - Request ID is returned in the response header
 *   - 404 returns OpenAI-compatible error shape
 *
 * What we do NOT test here:
 *   - Actual LLM responses (no real API keys in tests)
 *   - Streaming (tested separately with mock adapters in Sprint 3)
 */

import { describe, expect, test, beforeAll } from "bun:test";
import { createApp } from "@/gateway/app";
import { createLogger } from "@/observability/logger";
import type { Config } from "@/config/loader";

const TEST_API_KEY = "test-gateway-key-for-integration-testing";

const testConfig: Config = {
  port: 8082,
  host: "localhost",
  nodeEnv: "test",
  gatewayApiKey: TEST_API_KEY,
  databaseUrl: ":memory:",
  logLevel: "error",
  adminEnabled: false,
  adminUsername: "admin",
  adminPassword: "testpassword123",
  defaultRoutingStrategy: "round-robin",
  circuitBreakerThreshold: 5,
  circuitBreakerResetSeconds: 30,
};

const authHeader = `Bearer ${TEST_API_KEY}`;
let app: ReturnType<typeof createApp>;

beforeAll(() => {
  const logger = createLogger("error");
  app = createApp(testConfig, logger);
});

// ── Helpers ────────────────────────────────────────────────────────────────

function req(path: string, init?: RequestInit) {
  return app.fetch(new Request(`http://localhost${path}`, init));
}

function authedReq(path: string, init?: RequestInit) {
  return req(path, {
    ...init,
    headers: { Authorization: authHeader, "Content-Type": "application/json", ...init?.headers },
  });
}

// ── Health endpoint ────────────────────────────────────────────────────────

describe("GET /health", () => {
  test("returns 200 without auth", async () => {
    const res = await req("/health");
    expect(res.status).toBe(200);
  });

  test("returns status: ok", async () => {
    const res = await req("/health");
    const body = await res.json() as Record<string, unknown>;
    expect(body["status"]).toBe("ok");
  });

  test("includes X-Request-ID header", async () => {
    const res = await req("/health");
    expect(res.headers.get("X-Request-ID")).toBeTruthy();
  });
});

// ── Auth middleware ────────────────────────────────────────────────────────

describe("Authentication", () => {
  test("rejects requests with no Authorization header", async () => {
    const res = await req("/v1/models");
    expect(res.status).toBe(401);
  });

  test("rejects non-Bearer auth format", async () => {
    const res = await req("/v1/models", {
      headers: { Authorization: "Basic dXNlcjpwYXNz" },
    });
    expect(res.status).toBe(401);
  });

  test("rejects invalid API key", async () => {
    const res = await req("/v1/models", {
      headers: { Authorization: "Bearer wrong-key" },
    });
    expect(res.status).toBe(401);
  });

  test("accepts valid API key", async () => {
    const res = await authedReq("/v1/models");
    expect(res.status).toBe(200);
  });

  test("error response has OpenAI-compatible shape", async () => {
    const res = await req("/v1/models");
    const body = await res.json() as Record<string, unknown>;
    expect(body).toHaveProperty("error");
    const error = body["error"] as Record<string, unknown>;
    expect(error).toHaveProperty("message");
    expect(error).toHaveProperty("type");
    expect(error).toHaveProperty("code");
  });
});

// ── Models endpoint ────────────────────────────────────────────────────────

describe("GET /v1/models", () => {
  test("returns 200 with valid auth", async () => {
    const res = await authedReq("/v1/models");
    expect(res.status).toBe(200);
  });

  test("returns OpenAI-compatible models list shape", async () => {
    const res = await authedReq("/v1/models");
    const body = await res.json() as Record<string, unknown>;
    expect(body["object"]).toBe("list");
    expect(Array.isArray(body["data"])).toBe(true);
  });

  test("each model has required fields", async () => {
    const res = await authedReq("/v1/models");
    const body = await res.json() as { data: Array<Record<string, unknown>> };
    for (const model of body.data) {
      expect(model).toHaveProperty("id");
      expect(model).toHaveProperty("object", "model");
      expect(model).toHaveProperty("owned_by");
    }
  });
});

// ── Chat completions validation ────────────────────────────────────────────

describe("POST /v1/chat/completions — validation", () => {
  test("rejects request with no body", async () => {
    const res = await authedReq("/v1/chat/completions", { method: "POST" });
    expect(res.status).toBe(400);
  });

  test("rejects request missing model field", async () => {
    const res = await authedReq("/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
    });
    expect(res.status).toBe(400);
  });

  test("rejects request missing messages field", async () => {
    const res = await authedReq("/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-2.0-flash" }),
    });
    expect(res.status).toBe(400);
  });

  test("rejects empty messages array", async () => {
    const res = await authedReq("/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-2.0-flash", messages: [] }),
    });
    expect(res.status).toBe(400);
  });

  test("rejects invalid role in message", async () => {
    const res = await authedReq("/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-2.0-flash",
        messages: [{ role: "robot", content: "beep" }],
      }),
    });
    expect(res.status).toBe(400);
  });

  test("validation error has OpenAI-compatible shape", async () => {
    const res = await authedReq("/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "" }),
    });
    const body = await res.json() as Record<string, unknown>;
    expect(body).toHaveProperty("error");
    const error = body["error"] as Record<string, unknown>;
    expect(error["type"]).toBe("invalid_request_error");
  });

  test("returns 404 for unknown model (valid request shape)", async () => {
    const res = await authedReq("/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "does-not-exist",
        messages: [{ role: "user", content: "Hello" }],
      }),
    });
    expect(res.status).toBe(404);
  });
});

// ── 404 handler ────────────────────────────────────────────────────────────

describe("Unknown routes", () => {
  test("returns 404 for unknown paths", async () => {
    const res = await req("/does-not-exist");
    expect(res.status).toBe(404);
  });

  test("404 has OpenAI-compatible error shape", async () => {
    const res = await req("/does-not-exist");
    const body = await res.json() as Record<string, unknown>;
    expect(body).toHaveProperty("error");
  });
});

// ── Request correlation ────────────────────────────────────────────────────

describe("Request correlation", () => {
  test("generates a request ID when none provided", async () => {
    const res = await req("/health");
    const id = res.headers.get("X-Request-ID");
    expect(id).toBeTruthy();
    expect(typeof id).toBe("string");
  });

  test("echoes back client-provided request ID", async () => {
    const clientId = "my-client-request-id-123";
    const res = await req("/health", {
      headers: { "X-Request-ID": clientId },
    });
    expect(res.headers.get("X-Request-ID")).toBe(clientId);
  });
});

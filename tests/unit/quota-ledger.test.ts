/**
 * tests/unit/quota-ledger.test.ts
 *
 * Unit tests for the QuotaLedger.
 *
 * We use an in-memory SQLite database (:memory:) for tests —
 * fast, isolated, no cleanup needed between test runs.
 *
 * MNC practice: Test the data layer with a real database.
 * Mocking the DB client defeats the purpose — you're testing
 * your mock, not your code. Use :memory: SQLite instead.
 * It's just as fast as a mock but gives you real query behaviour.
 */

import { describe, expect, test, beforeEach } from "bun:test";
import { createDb } from "@/db/client";
import { QuotaLedger } from "@/quota/ledger";
import { createLogger } from "@/observability/logger";
import { providers, credentials } from "@/db/schema";

// ── Setup ──────────────────────────────────────────────────────────────────

function makeTestDb() {
  const db = createDb(":memory:");

  // Run inline schema creation for tests (no migration files needed in :memory:)
  const sqlite = (db as any).session?.client ?? (db as any).$client;
  if (sqlite) {
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS providers (
        id TEXT NOT NULL PRIMARY KEY,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        strategy TEXT,
        timeout_ms INTEGER DEFAULT 30000,
        max_retries INTEGER DEFAULT 2,
        base_url TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS credentials (
        id TEXT NOT NULL PRIMARY KEY,
        provider_id TEXT NOT NULL,
        label TEXT NOT NULL,
        keys_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        circuit_status TEXT NOT NULL DEFAULT 'closed',
        circuit_opened_at TEXT,
        circuit_reset_at TEXT,
        circuit_reason TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS usage_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        credential_id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        request_id TEXT,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL,
        success INTEGER NOT NULL,
        error_code TEXT,
        streaming INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS quota_windows (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        credential_id TEXT NOT NULL,
        window_key TEXT NOT NULL,
        window_type TEXT NOT NULL,
        total_requests INTEGER NOT NULL DEFAULT 0,
        success_requests INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        total_latency_ms INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(credential_id, window_key, window_type)
      );
    `);
  }

  return db;
}

async function setupTestData(db: ReturnType<typeof createDb>) {
  await db.insert(providers).values({ id: "gemini", name: "Google Gemini" });
  await db.insert(credentials).values({
    id: "cred-1",
    providerId: "gemini",
    label: "Test key",
    keysJson: JSON.stringify({ kind: "gemini", apiKey: "test-key" }),
    enabled: true,
    circuitStatus: "closed",
  });
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe("QuotaLedger.record()", () => {
  let db: ReturnType<typeof createDb>;
  let ledger: QuotaLedger;

  beforeEach(async () => {
    db = makeTestDb();
    ledger = new QuotaLedger(db, createLogger("error"));
    await setupTestData(db);
  });

  test("records a successful usage event", async () => {
    await ledger.record({
      credentialId: "cred-1",
      providerId: "gemini",
      modelId: "gemini-1.5-flash",
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      latencyMs: 350,
      success: true,
      streaming: false,
    });

    const window = await ledger.getWindow("cred-1", "monthly");
    expect(window).not.toBeNull();
    expect(window?.totalRequests).toBe(1);
    expect(window?.successRequests).toBe(1);
    expect(window?.totalTokens).toBe(150);
  });

  test("records a failed usage event", async () => {
    await ledger.record({
      credentialId: "cred-1",
      providerId: "gemini",
      modelId: "gemini-1.5-flash",
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      latencyMs: 5000,
      success: false,
      errorCode: "RATE_LIMITED",
      streaming: false,
    });

    const window = await ledger.getWindow("cred-1", "monthly");
    expect(window?.totalRequests).toBe(1);
    expect(window?.successRequests).toBe(0);
  });

  test("accumulates multiple requests in the same window", async () => {
    for (let i = 0; i < 5; i++) {
      await ledger.record({
        credentialId: "cred-1",
        providerId: "gemini",
        modelId: "gemini-1.5-flash",
        promptTokens: 100,
        completionTokens: 100,
        totalTokens: 200,
        latencyMs: 300,
        success: true,
        streaming: false,
      });
    }

    const window = await ledger.getWindow("cred-1", "monthly");
    expect(window?.totalRequests).toBe(5);
    expect(window?.successRequests).toBe(5);
    expect(window?.totalTokens).toBe(1000);
  });

  test("updates both monthly and daily windows", async () => {
    await ledger.record({
      credentialId: "cred-1",
      providerId: "gemini",
      modelId: "gemini-1.5-flash",
      promptTokens: 50,
      completionTokens: 50,
      totalTokens: 100,
      latencyMs: 200,
      success: true,
      streaming: false,
    });

    const monthly = await ledger.getWindow("cred-1", "monthly");
    const daily = await ledger.getWindow("cred-1", "daily");

    expect(monthly?.totalRequests).toBe(1);
    expect(daily?.totalRequests).toBe(1);
    expect(monthly?.totalTokens).toBe(100);
    expect(daily?.totalTokens).toBe(100);
  });

  test("returns null for window with no data", async () => {
    const window = await ledger.getWindow("cred-1", "monthly");
    expect(window).toBeNull();
  });

  test("never throws even if called with invalid credentialId", async () => {
    // record() must not throw — request already completed
    await expect(
      ledger.record({
        credentialId: "non-existent-cred",
        providerId: "gemini",
        modelId: "gemini-1.5-flash",
        promptTokens: 0, completionTokens: 0, totalTokens: 0,
        latencyMs: 100, success: true, streaming: false,
      }),
    ).resolves.toBeUndefined();
  });
});

describe("QuotaLedger.getWindow()", () => {
  let db: ReturnType<typeof createDb>;
  let ledger: QuotaLedger;

  beforeEach(async () => {
    db = makeTestDb();
    ledger = new QuotaLedger(db, createLogger("error"));
    await setupTestData(db);
  });

  test("calculates correct avgLatencyMs", async () => {
    await ledger.record({
      credentialId: "cred-1", providerId: "gemini", modelId: "m",
      promptTokens: 0, completionTokens: 0, totalTokens: 0,
      latencyMs: 100, success: true, streaming: false,
    });
    await ledger.record({
      credentialId: "cred-1", providerId: "gemini", modelId: "m",
      promptTokens: 0, completionTokens: 0, totalTokens: 0,
      latencyMs: 300, success: true, streaming: false,
    });

    const window = await ledger.getWindow("cred-1", "monthly");
    expect(window?.avgLatencyMs).toBe(200); // (100 + 300) / 2
  });
});

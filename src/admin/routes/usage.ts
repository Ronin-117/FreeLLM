/**
 * src/admin/routes/usage.ts
 *
 * Admin API — usage and quota dashboard endpoints.
 * Every handler is wrapped in try/catch so a DB hiccup returns a
 * clean JSON error instead of crashing the gateway process.
 */

import type { DbClient } from "@/db/client";
import { credentials } from "@/db/schema";
import type { AppEnv } from "@/gateway/types";
import type { CredentialPoolManager } from "@/pool/manager";
import type { QuotaLedger } from "@/quota/ledger";
import { Hono } from "hono";

export function createUsageRoutes(db: DbClient, ledger: QuotaLedger, pool: CredentialPoolManager) {
  const router = new Hono<AppEnv>();

  // ── GET /admin/api/usage/summary ────────────────────────────────────────
  router.get("/summary", async (c) => {
    try {
      const [windows, allCreds] = await Promise.all([
        ledger.getAllWindowsSummary("monthly"),
        db.select().from(credentials),
      ]);

      const summary = {
        totalCredentials: allCreds.length,
        activeCredentials: allCreds.filter((cr) => cr.enabled).length,
        currentMonth: {
          totalRequests: windows.reduce((s, w) => s + w.totalRequests, 0),
          successRequests: windows.reduce((s, w) => s + w.successRequests, 0),
          totalTokens: windows.reduce((s, w) => s + w.totalTokens, 0),
        },
        byProvider: groupByProvider(windows, allCreds),
      };

      return c.json({ summary });
    } catch (err) {
      c.get("logger").error({ error: String(err) }, "Failed to load usage summary");
      return c.json({ error: { message: "Failed to load usage summary" } }, 500);
    }
  });

  // ── GET /admin/api/usage/credentials/:id ────────────────────────────────
  router.get("/credentials/:id", async (c) => {
    try {
      const credId = c.req.param("id");

      const [monthly, daily, recentEvents] = await Promise.all([
        ledger.getWindow(credId, "monthly"),
        ledger.getWindow(credId, "daily"),
        ledger.getRecentEvents(credId, 20),
      ]);

      const liveStats = pool.getStats(credId);

      return c.json({
        credentialId: credId,
        monthly,
        daily,
        live: liveStats
          ? {
              activeRequests: liveStats.activeRequests,
              avgLatencyMs: Math.round(liveStats.avgLatencyMs),
              tokensThisWindow: liveStats.tokensThisWindow,
              lastSuccessAt: liveStats.lastSuccessAt?.toISOString() ?? null,
              lastFailureAt: liveStats.lastFailureAt?.toISOString() ?? null,
            }
          : null,
        recentEvents: recentEvents.map((e) => ({
          id: e.id,
          modelId: e.modelId,
          totalTokens: e.totalTokens,
          latencyMs: e.latencyMs,
          success: Boolean(e.success),
          errorCode: e.errorCode,
          streaming: Boolean(e.streaming),
          createdAt: e.createdAt,
        })),
      });
    } catch (err) {
      c.get("logger").error({ error: String(err) }, "Failed to load credential usage");
      return c.json({ error: { message: "Failed to load credential usage" } }, 500);
    }
  });

  // ── GET /admin/api/usage/events ─────────────────────────────────────────
  router.get("/events", async (c) => {
    try {
      const credId = c.req.query("credentialId") || null;
      const limit = Math.min(Number(c.req.query("limit") ?? "50"), 200);

      const events = await ledger.getRecentEvents(credId, limit);

      return c.json({
        events: events.map((e) => ({
          id: e.id,
          credentialId: e.credentialId,
          providerId: e.providerId,
          modelId: e.modelId,
          totalTokens: e.totalTokens,
          latencyMs: e.latencyMs,
          success: Boolean(e.success),
          errorCode: e.errorCode,
          streaming: Boolean(e.streaming),
          createdAt: e.createdAt,
        })),
      });
    } catch (err) {
      c.get("logger").error({ error: String(err) }, "Failed to load usage events");
      return c.json({ error: { message: "Failed to load usage events" } }, 500);
    }
  });

  return router;
}

// ── Helpers ────────────────────────────────────────────────────────────────

function groupByProvider(
  windows: Array<{ credentialId: string; totalRequests: number; totalTokens: number }>,
  allCreds: Array<{ id: string; providerId: string }>,
) {
  const byProvider: Record<string, { requests: number; tokens: number; credentials: number }> = {};

  for (const win of windows) {
    const cred = allCreds.find((c) => c.id === win.credentialId);
    if (!cred) continue;

    const existing = byProvider[cred.providerId] ?? { requests: 0, tokens: 0, credentials: 0 };
    existing.requests += win.totalRequests;
    existing.tokens += win.totalTokens;
    existing.credentials++;
    byProvider[cred.providerId] = existing;
  }

  return byProvider;
}

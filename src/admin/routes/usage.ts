/**
 * src/admin/routes/usage.ts
 *
 * Admin API — usage and quota dashboard endpoints.
 *
 *   GET /admin/usage/summary          → current month totals across all credentials
 *   GET /admin/usage/credentials/:id  → detailed usage for one credential
 *   GET /admin/usage/events           → recent event log (paginated)
 */

import { Hono } from "hono";
import type { DbClient } from "@/db/client";
import type { QuotaLedger } from "@/quota/ledger";
import type { CredentialPoolManager } from "@/pool/manager";
import type { AppEnv } from "@/gateway/types";
import { credentials } from "@/db/schema";
import { eq } from "drizzle-orm";

export function createUsageRoutes(
  db: DbClient,
  ledger: QuotaLedger,
  pool: CredentialPoolManager,
) {
  const router = new Hono<AppEnv>();

  // ── GET /admin/usage/summary ────────────────────────────────────────────
  // Current month totals across all credentials — the dashboard overview card
  router.get("/summary", async (c) => {
    const windows = await ledger.getAllWindowsSummary("monthly");
    const allCreds = await db.select().from(credentials);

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
  });

  // ── GET /admin/usage/credentials/:id ───────────────────────────────────
  // Usage breakdown for one credential — shown in the credential detail panel
  router.get("/credentials/:id", async (c) => {
    const credId = c.req.param("id");

    const [monthly, daily, recentEvents, liveStats] = await Promise.all([
      ledger.getWindow(credId, "monthly"),
      ledger.getWindow(credId, "daily"),
      ledger.getRecentEvents(credId, 20),
      Promise.resolve(pool.getStats(credId)),
    ]);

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
        success: e.success,
        errorCode: e.errorCode,
        streaming: e.streaming,
        createdAt: e.createdAt,
      })),
    });
  });

  // ── GET /admin/usage/events ─────────────────────────────────────────────
  // Recent event log — shows all activity across all credentials
  router.get("/events", async (c) => {
    const credId = c.req.query("credentialId");
    const limit = Math.min(Number(c.req.query("limit") ?? "50"), 200);

    const events = credId
      ? await ledger.getRecentEvents(credId, limit)
      : await ledger.getRecentEvents("", limit); // "" returns all in ledger impl

    return c.json({ events });
  });

  return router;
}

// ── Helpers ──────────────────────────────────────────────────────────────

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

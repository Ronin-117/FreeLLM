/**
 * src/quota/ledger.ts
 *
 * Quota ledger — records usage events and aggregates quota windows.
 *
 * Two responsibilities:
 * ──────────────────────
 *   1. record()        — INSERT a usage_event row after each request
 *   2. getWindow()     — SELECT aggregated usage for a credential + time period
 *   3. flush()         — sync in-memory pool stats to quota_windows table
 *
 * The ledger bridges the in-memory pool (fast, ephemeral) and the
 * database (slower, durable). It runs on two timescales:
 *
 *   HOT PATH  (every request):  record() inserts one row to usage_events
 *   COLD PATH (every 60s):      flush() aggregates usage_events into quota_windows
 *
 * Why two tables?
 * ──────────────────────────────────────────────────────────────────
 * usage_events is append-only and granular — every request is a row.
 * Querying it directly for "total tokens this month" means scanning
 * potentially millions of rows.
 *
 * quota_windows stores pre-aggregated summaries (total per month/day).
 * Dashboard queries hit quota_windows — fast, constant-time reads.
 * Analytics queries hit usage_events — full granularity when needed.
 *
 * This is the CQRS (Command Query Responsibility Segregation) pattern:
 * writes go to events (normalised), reads come from summaries (denormalised).
 * It's used by every analytics system at scale.
 *
 * MNC practice: Design for the read pattern, not just the write pattern.
 * The admin dashboard will query quota 100x more than events are written.
 * Optimise for the common case.
 */

import { eq, and, sql } from "drizzle-orm";
import type { DbClient } from "@/db/client";
import { usageEvents, quotaWindows } from "@/db/schema";
import type { NewUsageEvent } from "@/db/schema";
import type { Logger } from "@/observability/logger";

export interface UsageRecord {
  credentialId: string;
  providerId: string;
  modelId: string;
  requestId?: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  success: boolean;
  errorCode?: string;
  streaming: boolean;
}

export interface QuotaSummary {
  credentialId: string;
  windowKey: string;
  windowType: "monthly" | "daily";
  totalRequests: number;
  successRequests: number;
  totalTokens: number;
  avgLatencyMs: number;
}

export class QuotaLedger {
  constructor(
    private readonly db: DbClient,
    private readonly logger: Logger,
  ) {}

  // ── Write path (hot path — every request) ─────────────────────────────────

  /**
   * Record one usage event. Called after every request completes.
   * Inserts a row into usage_events — fast, simple, append-only.
   *
   * Also updates the in-memory quota_windows aggregation immediately
   * so the admin UI shows near-real-time data without waiting for flush().
   */
  async record(usage: UsageRecord): Promise<void> {
    const event: NewUsageEvent = {
      credentialId: usage.credentialId,
      providerId: usage.providerId,
      modelId: usage.modelId,
      requestId: usage.requestId,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      totalTokens: usage.totalTokens,
      latencyMs: usage.latencyMs,
      success: usage.success,
      errorCode: usage.errorCode,
      streaming: usage.streaming,
    };

    try {
      await this.db.insert(usageEvents).values(event);
      await this.updateQuotaWindow(usage);
    } catch (err) {
      // Never throw from record() — a DB error must not fail a request
      // The request already completed successfully from the client's view
      this.logger.error(
        { error: String(err), credentialId: usage.credentialId, event: "ledger_record_failed" },
        "Failed to record usage event — continuing",
      );
    }
  }

  // ── Read path (cold path — dashboard queries) ──────────────────────────────

  /**
   * Get aggregated quota usage for a credential in a time window.
   * Used by the admin dashboard and the cost-aware routing strategy.
   */
  async getWindow(
    credentialId: string,
    windowType: "monthly" | "daily",
    windowKey?: string,
  ): Promise<QuotaSummary | null> {
    const key = windowKey ?? this.currentWindowKey(windowType);

    const rows = await this.db
      .select()
      .from(quotaWindows)
      .where(
        and(
          eq(quotaWindows.credentialId, credentialId),
          eq(quotaWindows.windowKey, key),
          eq(quotaWindows.windowType, windowType),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row) return null;

    return {
      credentialId: row.credentialId,
      windowKey: row.windowKey,
      windowType: row.windowType as "monthly" | "daily",
      totalRequests: row.totalRequests,
      successRequests: row.successRequests,
      totalTokens: row.totalTokens,
      avgLatencyMs:
        row.totalRequests > 0
          ? Math.round(row.totalLatencyMs / row.totalRequests)
          : 0,
    };
  }

  /**
   * Get all credentials' monthly usage — for the admin dashboard overview.
   */
  async getAllWindowsSummary(windowType: "monthly" | "daily"): Promise<QuotaSummary[]> {
    const key = this.currentWindowKey(windowType);

    const rows = await this.db
      .select()
      .from(quotaWindows)
      .where(
        and(
          eq(quotaWindows.windowKey, key),
          eq(quotaWindows.windowType, windowType),
        ),
      );

    return rows.map((row) => ({
      credentialId: row.credentialId,
      windowKey: row.windowKey,
      windowType: row.windowType as "monthly" | "daily",
      totalRequests: row.totalRequests,
      successRequests: row.successRequests,
      totalTokens: row.totalTokens,
      avgLatencyMs:
        row.totalRequests > 0
          ? Math.round(row.totalLatencyMs / row.totalRequests)
          : 0,
    }));
  }

  /**
   * Get recent usage events for a credential — for the admin event log.
   */
  async getRecentEvents(credentialId: string, limit = 50) {
    return this.db
      .select()
      .from(usageEvents)
      .where(eq(usageEvents.credentialId, credentialId))
      .orderBy(sql`${usageEvents.createdAt} DESC`)
      .limit(limit);
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  /**
   * Upsert the quota_windows aggregation row.
   * SQLite's INSERT OR REPLACE gives us atomic upsert without a separate UPDATE.
   */
  private async updateQuotaWindow(usage: UsageRecord): Promise<void> {
    for (const windowType of ["monthly", "daily"] as const) {
      const windowKey = this.currentWindowKey(windowType);

      // Upsert: if row exists, add to counters; if not, create it
      await this.db
        .insert(quotaWindows)
        .values({
          credentialId: usage.credentialId,
          windowKey,
          windowType,
          totalRequests: 1,
          successRequests: usage.success ? 1 : 0,
          totalTokens: usage.totalTokens,
          totalLatencyMs: usage.latencyMs,
        })
        .onConflictDoUpdate({
          target: [
            quotaWindows.credentialId,
            quotaWindows.windowKey,
            quotaWindows.windowType,
          ],
          set: {
            totalRequests: sql`${quotaWindows.totalRequests} + 1`,
            successRequests: sql`${quotaWindows.successRequests} + ${usage.success ? 1 : 0}`,
            totalTokens: sql`${quotaWindows.totalTokens} + ${usage.totalTokens}`,
            totalLatencyMs: sql`${quotaWindows.totalLatencyMs} + ${usage.latencyMs}`,
            updatedAt: sql`(datetime('now'))`,
          },
        });
    }
  }

  /**
   * Returns the current window key for aggregation.
   * monthly: "2025-01"
   * daily:   "2025-01-15"
   */
  private currentWindowKey(windowType: "monthly" | "daily"): string {
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, "0");
    const day = String(now.getUTCDate()).padStart(2, "0");

    return windowType === "monthly"
      ? `${year}-${month}`
      : `${year}-${month}-${day}`;
  }
}

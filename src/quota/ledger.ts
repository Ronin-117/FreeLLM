/**
 * src/quota/ledger.ts
 *
 * Quota ledger — records usage events and aggregates quota windows.
 * Fixed: getRecentEvents() now correctly handles "all events" case,
 * and boolean fields are properly handled from SQLite integer storage.
 */

import type { DbClient } from "@/db/client";
import { quotaWindows, usageEvents } from "@/db/schema";
import type { NewUsageEvent } from "@/db/schema";
import type { Logger } from "@/observability/logger";
import { and, desc, eq, sql } from "drizzle-orm";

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

  // ── Write path ─────────────────────────────────────────────────────────────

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
      // SQLite stores booleans as 0/1 integers
      success: usage.success,
      errorCode: usage.errorCode,
      streaming: usage.streaming,
    };

    try {
      await this.db.insert(usageEvents).values(event);
      await this.updateQuotaWindow(usage);
    } catch (err) {
      // Never throw from record() — the request already completed
      this.logger.error(
        { error: String(err), credentialId: usage.credentialId, event: "ledger_record_failed" },
        "Failed to record usage event — continuing",
      );
    }
  }

  // ── Read path ──────────────────────────────────────────────────────────────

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
      avgLatencyMs: row.totalRequests > 0 ? Math.round(row.totalLatencyMs / row.totalRequests) : 0,
    };
  }

  async getAllWindowsSummary(windowType: "monthly" | "daily"): Promise<QuotaSummary[]> {
    const key = this.currentWindowKey(windowType);

    const rows = await this.db
      .select()
      .from(quotaWindows)
      .where(and(eq(quotaWindows.windowKey, key), eq(quotaWindows.windowType, windowType)));

    return rows.map((row) => ({
      credentialId: row.credentialId,
      windowKey: row.windowKey,
      windowType: row.windowType as "monthly" | "daily",
      totalRequests: row.totalRequests,
      successRequests: row.successRequests,
      totalTokens: row.totalTokens,
      avgLatencyMs: row.totalRequests > 0 ? Math.round(row.totalLatencyMs / row.totalRequests) : 0,
    }));
  }

  /**
   * Get recent events. If credentialId is omitted, returns ALL recent events.
   * Fixed: no longer passes empty string as a WHERE clause.
   */
  async getRecentEvents(credentialId: string | null | undefined, limit = 50) {
    const query = this.db.select().from(usageEvents).orderBy(desc(usageEvents.id)).limit(limit);

    // Only filter by credentialId when one is explicitly provided
    if (credentialId) {
      const rows = await this.db
        .select()
        .from(usageEvents)
        .where(eq(usageEvents.credentialId, credentialId))
        .orderBy(desc(usageEvents.id))
        .limit(limit);
      return this.normaliseEvents(rows);
    }

    const rows = await query;
    return this.normaliseEvents(rows);
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  /**
   * SQLite stores booleans as integers (0/1).
   * Drizzle returns them as numbers when using bun:sqlite.
   * Normalise them to proper JS booleans here so callers never have to think about it.
   */
  private normaliseEvents(rows: (typeof usageEvents.$inferSelect)[]) {
    return rows.map((e) => ({
      ...e,
      success: Boolean(e.success),
      streaming: Boolean(e.streaming),
    }));
  }

  private async updateQuotaWindow(usage: UsageRecord): Promise<void> {
    for (const windowType of ["monthly", "daily"] as const) {
      const windowKey = this.currentWindowKey(windowType);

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
          target: [quotaWindows.credentialId, quotaWindows.windowKey, quotaWindows.windowType],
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

  private currentWindowKey(windowType: "monthly" | "daily"): string {
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, "0");
    const day = String(now.getUTCDate()).padStart(2, "0");
    return windowType === "monthly" ? `${year}-${month}` : `${year}-${month}-${day}`;
  }
}

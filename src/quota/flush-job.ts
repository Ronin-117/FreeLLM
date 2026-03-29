/**
 * src/quota/flush-job.ts
 *
 * Background flush job — periodically syncs in-memory pool stats to the DB.
 *
 * Why a background job instead of writing to DB on every request?
 * ───────────────────────────────────────────────────────────────────
 * Writing to SQLite on every request adds DB latency to the hot path.
 * For a proxy that should be as fast as possible, this matters.
 *
 * Instead:
 *   - Pool stats live in memory (zero latency)
 *   - This job runs every 60 seconds and writes them to DB
 *   - On startup, we read DB → memory (restore after restart)
 *
 * Trade-off: If the process crashes, up to 60 seconds of stats are lost.
 * For routing decisions (which use memory stats), this is fine.
 * For billing, you'd use the usage_events table (written per-request).
 *
 * MNC practice: Background jobs for non-critical periodic work.
 * This pattern is used everywhere:
 *   - Prometheus: scrapes metrics every 15s
 *   - Redis: flushes to disk every N seconds (configurable)
 *   - APM agents: buffer and flush spans every few seconds
 *
 * The job is self-contained: it knows how to start, stop, and
 * handle errors without crashing the main process.
 */

import type { CredentialPoolManager } from "@/pool/manager";
import type { DbClient } from "@/db/client";
import { credentials } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { Logger } from "@/observability/logger";

export class StatsFlushJob {
  private intervalId: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly pool: CredentialPoolManager,
    private readonly db: DbClient,
    private readonly logger: Logger,
    private readonly intervalMs = 60_000, // flush every 60 seconds
  ) {}

  start(): void {
    if (this.intervalId) return; // Already running

    this.intervalId = setInterval(() => {
      // Fire-and-forget — errors are caught internally
      void this.flush();
    }, this.intervalMs);

    this.logger.info(
      { intervalMs: this.intervalMs, event: "flush_job_started" },
      "Stats flush job started",
    );
  }

  stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
      this.logger.info("Stats flush job stopped");
    }
  }

  /**
   * Flush in-memory pool stats to the credentials table in the DB.
   * Updates circuit_status, circuit_opened_at, and circuit_reset_at
   * so the state survives a process restart.
   */
  async flush(): Promise<void> {
    const providerIds = this.pool.getProviderIds();

    for (const providerId of providerIds) {
      const creds = this.pool.getCredentials(providerId);

      for (const cred of creds) {
        const breakerState = this.pool.getBreakerStatus(cred.id);
        if (!breakerState) continue;

        try {
          await this.db
            .update(credentials)
            .set({
              circuitStatus: breakerState.status,
              circuitOpenedAt:
                breakerState.status === "open"
                  ? new Date(breakerState.openedAt).toISOString()
                  : null,
              circuitResetAt:
                breakerState.status === "open"
                  ? new Date(breakerState.resetAt).toISOString()
                  : null,
              circuitReason:
                breakerState.status === "open" ? breakerState.reason : null,
              updatedAt: new Date().toISOString(),
            })
            .where(eq(credentials.id, cred.id));
        } catch (err) {
          // Never crash the flush job — just log and continue
          this.logger.error(
            { credentialId: cred.id, error: String(err), event: "flush_error" },
            "Failed to flush credential state",
          );
        }
      }
    }

    this.logger.debug({ event: "stats_flushed" }, "Stats flushed to DB");
  }
}

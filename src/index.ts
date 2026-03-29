/**
 * src/index.ts
 *
 * LLM Gateway — entrypoint. Sprint 4: database + quota ledger wired in.
 *
 * Boot sequence:
 *   1. Load + validate config from env
 *   2. Initialise structured logger
 *   3. Create + migrate database
 *   4. Create credential pool manager
 *   5. Create provider registry + quota ledger
 *   6. Seed pool from env vars + restore circuit breaker state from DB
 *   7. Start stats flush background job
 *   8. Start Hono HTTP server
 *   9. Register graceful shutdown handlers
 */

import { loadConfig } from "@/config/loader";
import { createLogger } from "@/observability/logger";
import { createDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { CredentialPoolManager } from "@/pool/manager";
import { ProviderRegistry } from "@/providers/registry";
import { QuotaLedger } from "@/quota/ledger";
import { StatsFlushJob } from "@/quota/flush-job";

// ── 1. Config ─────────────────────────────────────────────────────────────────
const config = loadConfig();
const logger = createLogger(config.logLevel);

logger.info({ port: config.port, env: config.nodeEnv }, "LLM Gateway starting...");

// ── 2. Database ───────────────────────────────────────────────────────────────
logger.info({ url: config.databaseUrl }, "Initialising database...");
const db = createDb(config.databaseUrl);
await runMigrations(config.databaseUrl);
logger.info("Database ready");

// ── 3. Pool manager ───────────────────────────────────────────────────────────
const pool = new CredentialPoolManager(
  {
    defaultStrategy: config.defaultRoutingStrategy,
    circuitBreakerThreshold: config.circuitBreakerThreshold,
    circuitBreakerResetMs: config.circuitBreakerResetSeconds * 1000,
  },
  logger,
);

// ── 4. Quota ledger ───────────────────────────────────────────────────────────
const ledger = new QuotaLedger(db, logger);

// ── 5. Provider registry ──────────────────────────────────────────────────────
const registry = new ProviderRegistry();

// ── 6. Seed credentials ───────────────────────────────────────────────────────
await registry.seedFromEnv(pool, logger);

const providerIds = pool.getProviderIds();
if (providerIds.length === 0) {
  logger.warn(
    "No provider credentials configured. Set GEMINI_API_KEYS, OPENROUTER_API_KEYS, " +
    "GROK_API_KEYS, or OLLAMA_BASE_URL in your .env file.",
  );
} else {
  logger.info({ providers: providerIds }, "Providers ready");
}

// ── 7. Background jobs ────────────────────────────────────────────────────────
const flushJob = new StatsFlushJob(pool, db, logger);
flushJob.start();

// ── 8. HTTP server ────────────────────────────────────────────────────────────
const { createApp } = await import("@/gateway/app");

const app = createApp(config, logger, { registry, pool, db, ledger });

const server = Bun.serve({
  port: config.port,
  hostname: config.host,
  fetch: app.fetch,
});

logger.info({ url: `http://${config.host}:${config.port}` }, "Gateway ready");
logger.info({ url: `http://${config.host}:${config.port}/admin` }, "Admin API ready");

// ── 9. Graceful shutdown ──────────────────────────────────────────────────────
const shutdown = async (signal: string) => {
  logger.info({ signal }, "Shutdown signal received — draining...");
  flushJob.stop();
  // Final flush before exit — ensure all stats are persisted
  await flushJob.flush();
  server.stop();
  logger.info("Gateway stopped cleanly");
  process.exit(0);
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

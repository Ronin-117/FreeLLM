/**
 * src/index.ts — Boot sequence with model discovery.
 */

import { loadConfig } from "@/config/loader";
import { createDb } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { createLogger } from "@/observability/logger";
import { CredentialPoolManager } from "@/pool/manager";
import { ProviderRegistry } from "@/providers/registry";
import { StatsFlushJob } from "@/quota/flush-job";
import { QuotaLedger } from "@/quota/ledger";

const config = loadConfig();
const logger = createLogger(config.logLevel);

logger.info({ port: config.port, env: config.nodeEnv }, "LLM Gateway starting...");

// 1. Migrations first — tables must exist before we open Drizzle
logger.info({ url: config.databaseUrl }, "Running database migrations...");
try {
  await runMigrations(config.databaseUrl);
  logger.info("Database migrations complete");
} catch (err) {
  logger.error({ error: String(err) }, "Migration failed — cannot start");
  process.exit(1);
}

// 2. Drizzle connection
const db = createDb(config.databaseUrl);

// 3. Pool manager
const pool = new CredentialPoolManager(
  {
    defaultStrategy: config.defaultRoutingStrategy,
    circuitBreakerThreshold: config.circuitBreakerThreshold,
    circuitBreakerResetMs: config.circuitBreakerResetSeconds * 1000,
  },
  logger,
);

// 4. Quota ledger
const ledger = new QuotaLedger(db, logger);

// 5. Registry
const registry = new ProviderRegistry();

// 6. Seed credentials from env
await registry.seedFromEnv(pool, logger);

const providerIds = pool.getProviderIds();
if (providerIds.length === 0) {
  logger.warn(
    "No provider credentials configured. Set GEMINI_API_KEYS, OPENROUTER_API_KEYS, GROK_API_KEYS, or OLLAMA_BASE_URL in .env",
  );
} else {
  logger.info({ providers: providerIds }, "Providers ready");
}

// 7. Discover models from each provider's API (non-blocking — runs in background)
// We don't await this so it doesn't slow down startup
registry.discoverModels(pool, logger).catch((err) => {
  logger.warn(
    { error: String(err) },
    "Background model discovery failed — using static model lists",
  );
});

// 8. Background flush job
const flushJob = new StatsFlushJob(pool, db, logger);
flushJob.start();

// 9. HTTP server
const { createApp } = await import("@/gateway/app");
const app = createApp(config, logger, { registry, pool, db, ledger });

const server = Bun.serve({
  port: config.port,
  hostname: config.host,
  fetch: app.fetch,
});

logger.info({ url: `http://${config.host}:${config.port}` }, "Gateway ready");
logger.info("Admin UI (dev): cd packages/ui && bun run dev → http://localhost:5173/admin/");

// 10. Graceful shutdown
const shutdown = async (signal: string) => {
  logger.info({ signal }, "Shutdown — draining...");
  flushJob.stop();
  await flushJob.flush();
  server.stop();
  logger.info("Gateway stopped cleanly");
  process.exit(0);
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

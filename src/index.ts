/**
 * src/index.ts
 *
 * LLM Gateway — entrypoint. Sprint 3: real providers + pool wired in.
 *
 * Boot sequence:
 *   1. Load + validate config from env
 *   2. Initialise structured logger
 *   3. Create credential pool manager
 *   4. Create provider registry
 *   5. Seed pool from environment variables (GEMINI_API_KEYS, etc.)
 *   6. Start Hono HTTP server
 *   7. Register graceful shutdown handlers
 */

import { loadConfig } from "@/config/loader";
import { createLogger } from "@/observability/logger";
import { CredentialPoolManager } from "@/pool/manager";
import { ProviderRegistry } from "@/providers/registry";

// ── 1. Config ─────────────────────────────────────────────────────────────────
const config = loadConfig();
const logger = createLogger(config.logLevel);

logger.info({ port: config.port, env: config.nodeEnv }, "LLM Gateway starting...");

// ── 2. Pool manager ───────────────────────────────────────────────────────────
const pool = new CredentialPoolManager(
  {
    defaultStrategy: config.defaultRoutingStrategy,
    circuitBreakerThreshold: config.circuitBreakerThreshold,
    circuitBreakerResetMs: config.circuitBreakerResetSeconds * 1000,
  },
  logger,
);

// ── 3. Provider registry ──────────────────────────────────────────────────────
const registry = new ProviderRegistry();

// ── 4. Seed credentials from environment variables ────────────────────────────
await registry.seedFromEnv(pool, logger);

const providerIds = pool.getProviderIds();
if (providerIds.length === 0) {
  logger.warn(
    "No provider credentials configured. Set GEMINI_API_KEYS, OPENROUTER_API_KEYS, " +
    "GROK_API_KEYS, or OLLAMA_BASE_URL in your .env file, or add them via the admin UI.",
  );
} else {
  logger.info({ providers: providerIds }, "Providers ready");
}

// ── 5. HTTP server ────────────────────────────────────────────────────────────
const { createApp } = await import("@/gateway/app");

const app = createApp(config, logger, { registry, pool });

const server = Bun.serve({
  port: config.port,
  hostname: config.host,
  fetch: app.fetch,
});

logger.info({ url: `http://${config.host}:${config.port}` }, "Gateway ready");
logger.info({ url: `http://${config.host}:${config.port}/admin` }, "Admin UI ready");

// ── 6. Graceful shutdown ──────────────────────────────────────────────────────
const shutdown = async (signal: string) => {
  logger.info({ signal }, "Shutdown signal received — draining connections...");
  server.stop();
  logger.info("Gateway stopped cleanly");
  process.exit(0);
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

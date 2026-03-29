/**
 * src/index.ts
 *
 * LLM Gateway — entrypoint
 *
 * This file is intentionally minimal. It wires together the pieces
 * that each module owns. Business logic never lives here.
 *
 * Boot sequence:
 *   1. Load + validate config from env
 *   2. Initialise logger
 *   3. Start the Hono HTTP server
 *   4. Register graceful shutdown handlers
 */

import { loadConfig } from "@/config/loader";
import { createLogger } from "@/observability/logger";

// ── 1. Config ─────────────────────────────────────────────────────────────────
// Config is loaded once at startup. If the env is invalid, we crash fast
// with a clear error rather than silently misbehaving at request time.
const config = loadConfig();
const logger = createLogger(config.logLevel);

logger.info(
  { port: config.port, env: config.nodeEnv },
  "LLM Gateway starting...",
);

// ── 2. App ────────────────────────────────────────────────────────────────────
// Imported after config + logger are ready.
const { createApp } = await import("@/gateway/app");

const app = createApp(config, logger);

const server = Bun.serve({
  port: config.port,
  hostname: config.host,
  fetch: app.fetch,
});

logger.info(
  { url: `http://${config.host}:${config.port}` },
  "Gateway ready",
);

// ── 3. Graceful shutdown ──────────────────────────────────────────────────────
// On SIGTERM/SIGINT: stop accepting new requests, let in-flight ones finish,
// then exit cleanly. This is what separates a production server from a script.
const shutdown = async (signal: string) => {
  logger.info({ signal }, "Shutdown signal received");
  server.stop();
  logger.info("Gateway stopped");
  process.exit(0);
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

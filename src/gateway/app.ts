/**
 * src/gateway/app.ts
 *
 * Sprint 0 stub — health check only.
 * Full implementation arrives in Sprint 2.
 *
 * The structure is already correct:
 *  - createApp() is a factory function, not a singleton
 *  - Config and Logger are injected (not imported globally)
 *  - This makes the app fully testable — pass in test config, done
 */

import { Hono } from "hono";
import type { Config } from "@/config/loader";
import type { Logger } from "@/observability/logger";

export function createApp(config: Config, logger: Logger) {
  const app = new Hono();

  // Health check — used by Docker, load balancers, and uptime monitors.
  // Must always return 200 quickly with no auth required.
  app.get("/health", (c) => {
    logger.debug("Health check");
    return c.json({
      status: "ok",
      version: "0.1.0",
      env: config.nodeEnv,
    });
  });

  // Sprint 2 will add:
  //   POST /v1/chat/completions  — main gateway endpoint
  //   GET  /v1/models            — list available models
  //   GET  /admin/*              — admin dashboard + API

  return app;
}

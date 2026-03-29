/**
 * src/gateway/middleware/logger.ts
 *
 * HTTP request/response logging middleware.
 *
 * Logs every request with:
 *   - HTTP method and path
 *   - Response status code
 *   - Duration in milliseconds
 *   - Request ID (for correlation)
 *
 * This gives you a complete audit trail of all traffic.
 * In production, these logs flow into Datadog/Grafana where you
 * can build dashboards: requests/sec, error rate, p99 latency.
 *
 * MNC practice: Log at the infrastructure level, not the business level.
 * This middleware logs every HTTP request automatically — route handlers
 * don't need to log "request received" / "request completed" themselves.
 * They only log business events (e.g. "routing to gemini", "circuit opened").
 */

import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../types";

export const loggerMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  const start = Date.now();
  const method = c.req.method;
  const path = new URL(c.req.url).pathname;

  // Log the incoming request
  c.get("logger").info({ method, path, event: "request_start" }, "Incoming request");

  await next();

  const latencyMs = Date.now() - start;
  const status = c.res.status;

  // Choose log level based on status code:
  //   2xx/3xx → info  (normal)
  //   4xx     → warn  (client error, worth noting)
  //   5xx     → error (our fault, needs attention)
  const level = status >= 500 ? "error" : status >= 400 ? "warn" : "info";

  c.get("logger")[level](
    { method, path, status, latencyMs, event: "request_end" },
    "Request completed",
  );
});

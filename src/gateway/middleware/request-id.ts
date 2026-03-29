/**
 * src/gateway/middleware/request-id.ts
 *
 * Assigns a unique ID to every incoming request.
 *
 * Why every request needs an ID:
 * ──────────────────────────────
 * In a system handling thousands of concurrent requests, log lines
 * from different requests are interleaved. Without a request ID,
 * you cannot tell which log lines belong to the same request.
 *
 * With a request ID, you query your log tool:
 *   requestId = "a3f9b2c1" → see the entire journey of that one request
 *
 * This is called distributed tracing at the request level. Every
 * company running services at scale does this (Stripe, Datadog, etc.)
 *
 * We set it in two places:
 *   1. c.set("requestId", id)  — available to all downstream middleware
 *   2. X-Request-ID header     — returned to the client so they can
 *                                reference it in support requests
 */

import { createMiddleware } from "hono/factory";
import { childLogger } from "@/observability/logger";
import type { AppEnv } from "../types";

export const requestIdMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  // Use the client's request ID if provided (allows end-to-end tracing),
  // otherwise generate a new one.
  // crypto.randomUUID() is available natively in Bun/Node 19+
  const requestId =
    c.req.header("X-Request-ID") ?? crypto.randomUUID();

  // Store on context — accessible as c.get("requestId") everywhere downstream
  c.set("requestId", requestId);

  // Create a child logger that includes requestId on every line
  const logger = c.get("logger");
  c.set("logger", childLogger(logger, requestId));

  // Echo back so clients can reference it
  c.header("X-Request-ID", requestId);

  await next();
});

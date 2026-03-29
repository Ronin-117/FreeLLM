/**
 * src/gateway/app.ts
 *
 * The Hono application factory — Sprint 3: real providers + pool wired in.
 *
 * Middleware execution order:
 *  1. requestIdMiddleware  — assigns ID, creates child logger
 *  2. loggerMiddleware     — logs every request/response
 *  3. authMiddleware       — rejects unauthenticated requests early
 *  4. validateChatRequest  — validates body before hitting route handler
 *  5. Route handler        — thin, orchestrates adapters
 *  6. onError              — catches anything that escapes handlers
 *
 * Sprint 3 change: createApp now accepts a ProviderRegistry and
 * CredentialPoolManager, injected from index.ts. This keeps the
 * app factory testable — tests inject stubs, production injects real ones.
 */

import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Config } from "@/config/loader";
import type { Logger } from "@/observability/logger";
import type { AppEnv } from "./types";

import { requestIdMiddleware } from "./middleware/request-id";
import { loggerMiddleware } from "./middleware/logger";
import { authMiddleware } from "./middleware/auth";
import { validateChatRequest } from "./middleware/validate";
import { createErrorHandler } from "./middleware/error-handler";
import { createChatRoutes } from "./routes/chat";
import { createModelsRoutes } from "./routes/models";

import type { ProviderRegistry } from "@/providers/registry";
import type { CredentialPoolManager } from "@/pool/manager";

export interface AppDependencies {
  registry: ProviderRegistry;
  pool: CredentialPoolManager;
}

export function createApp(config: Config, logger: Logger, deps?: AppDependencies) {
  const app = new Hono<AppEnv>();

  // ── Global middleware ────────────────────────────────────────────────────

  app.use(
    "*",
    cors({
      origin: config.nodeEnv === "production" ? [] : "*",
      allowMethods: ["GET", "POST", "OPTIONS"],
      allowHeaders: ["Authorization", "Content-Type", "X-Request-ID"],
      exposeHeaders: ["X-Request-ID"],
    }),
  );

  app.use("*", async (c, next) => {
    c.set("config", config);
    c.set("logger", logger);
    await next();
  });

  app.use("*", requestIdMiddleware);
  app.use("*", loggerMiddleware);

  // ── Public routes ─────────────────────────────────────────────────────────

  app.get("/health", (c) => {
    const providerCount = deps?.registry.getAllModels().length ?? 0;
    return c.json({
      status: "ok",
      version: "0.1.0",
      env: config.nodeEnv,
      timestamp: new Date().toISOString(),
      providers: providerCount > 0 ? "configured" : "none",
    });
  });

  // ── OpenAI-compatible API ─────────────────────────────────────────────────

  const v1 = new Hono<AppEnv>();
  v1.use("*", authMiddleware);

  // GET /v1/models
  v1.route(
    "/models",
    createModelsRoutes(() => deps?.registry.getAllModels() ?? []),
  );

  // POST /v1/chat/completions
  const chatRouter = new Hono<AppEnv>();
  chatRouter.use("*", validateChatRequest);
  chatRouter.route(
    "/",
    createChatRoutes(
      (providerId) => deps?.registry.getAdapter(providerId),
      (alias) => deps?.registry.resolveModel(alias),
      deps?.pool,
    ),
  );
  v1.route("/chat/completions", chatRouter);

  app.route("/v1", v1);

  // ── Error handling ────────────────────────────────────────────────────────

  app.onError(createErrorHandler());

  app.notFound((c) => {
    return c.json(
      {
        error: {
          message: `Route ${c.req.method} ${new URL(c.req.url).pathname} not found`,
          type: "invalid_request_error",
          code: "route_not_found",
          param: null,
        },
      },
      404,
    );
  });

  return app;
}

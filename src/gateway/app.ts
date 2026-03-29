/**
 * src/gateway/app.ts
 *
 * Sprint 4: database, quota ledger, and admin API wired in.
 *
 * New in this sprint:
 *   - AppDependencies includes db and ledger
 *   - Admin routes mounted at /admin (basic auth protected)
 *   - Usage ledger records every request result
 */

import { Hono } from "hono";
import { cors } from "hono/cors";
import { basicAuth } from "hono/basic-auth";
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
import type { DbClient } from "@/db/client";
import type { QuotaLedger } from "@/quota/ledger";
import { createProviderRoutes } from "@/admin/routes/providers";
import { createUsageRoutes } from "@/admin/routes/usage";

export interface AppDependencies {
  registry: ProviderRegistry;
  pool: CredentialPoolManager;
  db?: DbClient;
  ledger?: QuotaLedger;
}

export function createApp(config: Config, logger: Logger, deps?: AppDependencies) {
  const app = new Hono<AppEnv>();

  // ── Global middleware ────────────────────────────────────────────────────
  app.use("*", cors({
    origin: config.nodeEnv === "production" ? [] : "*",
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Authorization", "Content-Type", "X-Request-ID"],
    exposeHeaders: ["X-Request-ID"],
  }));

  app.use("*", async (c, next) => {
    c.set("config", config);
    c.set("logger", logger);
    await next();
  });

  app.use("*", requestIdMiddleware);
  app.use("*", loggerMiddleware);

  // ── Public routes ─────────────────────────────────────────────────────────
  app.get("/health", (c) => {
    return c.json({
      status: "ok",
      version: "0.1.0",
      env: config.nodeEnv,
      timestamp: new Date().toISOString(),
    });
  });

  // ── OpenAI-compatible API ─────────────────────────────────────────────────
  const v1 = new Hono<AppEnv>();
  v1.use("*", authMiddleware);

  v1.route("/models", createModelsRoutes(() => deps?.registry.getAllModels() ?? []));

  const chatRouter = new Hono<AppEnv>();
  chatRouter.use("*", validateChatRequest);
  chatRouter.route(
    "/",
    createChatRoutes(
      (providerId) => deps?.registry.getAdapter(providerId),
      (alias) => deps?.registry.resolveModel(alias),
      deps?.pool,
      deps?.ledger,
    ),
  );
  v1.route("/chat/completions", chatRouter);

  app.route("/v1", v1);

  // ── Admin UI + API ────────────────────────────────────────────────────────
  if (config.adminEnabled && deps?.db && deps.pool) {
    const admin = new Hono<AppEnv>();

    // Basic auth protects all /admin/* routes
    admin.use(
      "*",
      basicAuth({
        username: config.adminUsername,
        password: config.adminPassword,
      }),
    );

    // Admin API routes
    admin.route("/providers", createProviderRoutes(deps.db, deps.pool));
    if (deps.ledger) {
      admin.route("/usage", createUsageRoutes(deps.db, deps.ledger, deps.pool));
    }

    // Health summary for admin dashboard
    admin.get("/status", (c) => {
      const providerIds = deps.pool?.getProviderIds() ?? [];
      return c.json({
        providers: providerIds,
        uptime: process.uptime(),
        memoryMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
      });
    });

    app.route("/admin", admin);
    logger.debug("Admin API mounted at /admin");
  }

  // ── Error handling ────────────────────────────────────────────────────────
  app.onError(createErrorHandler());

  app.notFound((c) => {
    return c.json({
      error: {
        message: `Route ${c.req.method} ${new URL(c.req.url).pathname} not found`,
        type: "invalid_request_error",
        code: "route_not_found",
        param: null,
      },
    }, 404);
  });

  return app;
}

/**
 * src/gateway/app.ts — wires resolveModelWithFallbacks into chat route.
 */

import type { Config } from "@/config/loader";
import type { Logger } from "@/observability/logger";
import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { cors } from "hono/cors";
import type { AppEnv } from "./types";

import { authMiddleware } from "./middleware/auth";
import { createErrorHandler } from "./middleware/error-handler";
import { loggerMiddleware } from "./middleware/logger";
import { requestIdMiddleware } from "./middleware/request-id";
import { validateChatRequest } from "./middleware/validate";
import { createChatRoutes } from "./routes/chat";
import { createModelsRoutes } from "./routes/models";

import { createProviderRoutes } from "@/admin/routes/providers";
import { createUsageRoutes } from "@/admin/routes/usage";
import type { DbClient } from "@/db/client";
import type { CredentialPoolManager } from "@/pool/manager";
import type { ProviderRegistry } from "@/providers/registry";
import type { QuotaLedger } from "@/quota/ledger";

export interface AppDependencies {
  registry: ProviderRegistry;
  pool: CredentialPoolManager;
  db?: DbClient;
  ledger?: QuotaLedger;
}

export function createApp(config: Config, logger: Logger, deps?: AppDependencies) {
  const app = new Hono<AppEnv>();

  app.use(
    "*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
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

  // ── Public ─────────────────────────────────────────────────────────────────
  app.get("/health", (c) =>
    c.json({
      status: "ok",
      version: "0.1.0",
      env: config.nodeEnv,
      timestamp: new Date().toISOString(),
    }),
  );

  // ── /v1/* — OpenAI-compatible API ──────────────────────────────────────────
  const v1 = new Hono<AppEnv>();
  v1.use("*", authMiddleware);

  v1.route(
    "/models",
    createModelsRoutes(() => deps?.registry.getAllModels() ?? []),
  );

  const chatRouter = new Hono<AppEnv>();
  chatRouter.use("*", validateChatRequest);
  chatRouter.route(
    "/",
    createChatRoutes(
      (providerId) => deps?.registry.getAdapter(providerId),
      // Pass fallback-aware resolver — this is the key change
      (alias) => deps?.registry.resolveModelWithFallbacks(alias) ?? [],
      deps?.pool,
      deps?.ledger,
    ),
  );
  v1.route("/chat/completions", chatRouter);
  app.route("/v1", v1);

  // ── /admin/api/* — Admin REST API ───────────────────────────────────────────
  if (config.adminEnabled && deps?.db && deps.pool) {
    const adminApi = new Hono<AppEnv>();
    adminApi.use("*", authMiddleware);

    adminApi.route("/providers", createProviderRoutes(deps.db, deps.pool));

    if (deps.ledger) {
      adminApi.route("/usage", createUsageRoutes(deps.db, deps.ledger, deps.pool));
    }

    // Status + discovered models
    adminApi.get("/status", (c) =>
      c.json({
        providers: deps.pool?.getProviderIds() ?? [],
        uptime: Math.round(process.uptime()),
        memoryMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
      }),
    );

    adminApi.get("/models/discovered", (c) => {
      const map = deps.registry?.getDiscoveredModels() ?? new Map();
      const result: Record<string, unknown> = {};
      for (const [k, v] of map) result[k] = v;
      return c.json({ models: result });
    });

    app.route("/admin/api", adminApi);
    logger.info("Admin API mounted at /admin/api");
  }

  // ── Admin UI ────────────────────────────────────────────────────────────────
  app.get("/admin", (c) => c.redirect("/admin/"));

  if (config.nodeEnv === "production") {
    app.use(
      "/admin/*",
      serveStatic({
        root: "./dist/ui",
        rewriteRequestPath: (path) => path.replace(/^\/admin/, ""),
      }),
    );
    app.get("/admin/*", serveStatic({ path: "./dist/ui/index.html" }));
  } else {
    app.get("/admin/*", (c) =>
      c.html(`<!DOCTYPE html>
<html><head><title>LLM Gateway Admin</title></head>
<body style="font-family:system-ui;padding:40px;background:#0f0f11;color:#e2e2e8;line-height:1.6">
  <h2 style="color:#f0f0f5">Admin UI — Development Mode</h2>
  <p style="color:#909090">The React admin UI runs on a separate Vite dev server.</p>
  <p style="margin-top:20px">
    <strong style="color:#e2e2e8">Start the UI:</strong><br/>
    <code style="display:inline-block;margin-top:8px;background:#1e1e26;padding:8px 14px;border-radius:6px;color:#a89af9">
      cd packages/ui &amp;&amp; bun run dev
    </code>
  </p>
  <p style="margin-top:16px">
    Then open: <a href="http://localhost:5173/admin/" style="color:#7c6dfa">http://localhost:5173/admin/</a>
  </p>
  <p style="margin-top:16px;color:#606070;font-size:13px">
    Admin API: <a href="/admin/api/status" style="color:#7c6dfa">/admin/api/status</a>
    (Bearer: your GATEWAY_API_KEY)
  </p>
</body></html>`),
    );
  }

  app.onError(createErrorHandler());

  app.notFound((c) =>
    c.json(
      {
        error: {
          message: `Route ${c.req.method} ${new URL(c.req.url).pathname} not found`,
          type: "invalid_request_error",
          code: "route_not_found",
          param: null,
        },
      },
      404,
    ),
  );

  return app;
}

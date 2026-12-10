import crypto from "node:crypto";
import type { AppConfig } from "@/config";
import type { AppDatabase } from "@/db/database";
import type { Logger } from "@/logger";
import type { ProviderCircuitBreaker } from "@/router/circuit-breaker";
import { getVersionInfo } from "@/version";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { createAuthRoutes } from "./routes/auth";
import type { AppEnv } from "./routes/middleware";
import { createPlaygroundRoutes } from "./routes/playground";
import { createProjectsRoutes } from "./routes/projects";
import { createProvidersRoutes } from "./routes/providers";
import { createUsageRoutes } from "./routes/usage";
import { createV1Routes } from "./routes/v1";

export function createApp(params: {
  config: AppConfig;
  logger: Logger;
  db: AppDatabase;
  breaker: ProviderCircuitBreaker;
  sessionSecret: string;
}) {
  const { config, logger, db, breaker, sessionSecret } = params;
  const app = new Hono<AppEnv>();
  const versionInfo = getVersionInfo();

  const allowedOrigins = config.corsOrigins
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  // Dynamic CORS for /v1/* and public routes (and allowlisted origins for /api/*)
  app.use(
    "/v1/*",
    cors({
      origin: (origin) => {
        if (allowedOrigins.includes("*")) return "*";
        return allowedOrigins.includes(origin) ? origin : allowedOrigins[0] ?? "";
      },
      allowMethods: ["GET", "POST", "OPTIONS"],
      allowHeaders: [
        "Authorization",
        "Content-Type",
        "X-Request-ID",
        "X-Router-Load",
        "X-Router-Quality",
        "X-Router-Timeout-Ms",
      ],
      exposeHeaders: [
        "X-Request-ID",
        "X-Router-Provider",
        "X-Router-Model",
        "X-Router-Fallback-Depth",
        "X-Router-Attempts",
        "X-Router-Latency-Ms",
      ],
    }),
  );

  app.use(
    "/api/*",
    cors({
      origin: (origin) => {
        if (allowedOrigins.includes("*")) return origin || "*";
        return allowedOrigins.includes(origin) ? origin : "";
      },
      credentials: true,
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Authorization", "Content-Type", "X-Request-ID", "X-Requested-With"],
      exposeHeaders: ["X-Request-ID"],
    }),
  );

  // Context injection + proxy header awareness + request ID
  app.use("*", async (c, next) => {
    const requestId = c.req.header("x-request-id") ?? crypto.randomUUID();
    const forwardedFor = c.req.header("x-forwarded-for");
    const clientIp = forwardedFor ? (forwardedFor.split(",")[0]?.trim() ?? "unknown") : "direct";

    c.set("config", config);
    c.set("db", db);
    c.set("breaker", breaker);
    c.set("sessionSecret", sessionSecret);
    c.set("requestId", requestId);
    c.set("clientIp", clientIp);
    c.set("logger", logger.child({ requestId }));
    c.header("X-Request-ID", requestId);

    const start = Date.now();
    await next();
    const latencyMs = Date.now() - start;

    const reqPath = new URL(c.req.url).pathname;
    if (reqPath !== "/health") {
      c.get("logger").info(
        { method: c.req.method, path: reqPath, status: c.res.status, latencyMs, clientIp },
        "HTTP request",
      );
    }
  });

  // ── Health & Runtime Public Config ────────────────────────────────────────
  app.get("/health", (c) => c.json({ status: "ok" }));

  app.get("/api/config/public", (c) =>
    c.json({
      appName: config.appName,
      version: versionInfo.version,
      buildSha: versionInfo.buildSha,
      displayVersion: versionInfo.displayVersion,
      nodeEnv: config.nodeEnv,
      needsSetup: db.countUsers() === 0,
    }),
  );

  // ── Management API ────────────────────────────────────────────────────────
  app.route("/api/auth", createAuthRoutes());
  app.route("/api/providers", createProvidersRoutes());
  app.route("/api/projects", createProjectsRoutes());
  app.route("/api/usage", createUsageRoutes());
  app.route("/api/playground", createPlaygroundRoutes());

  // ── OpenAI-Compatible Data Plane ──────────────────────────────────────────
  app.route("/v1", createV1Routes());

  // ── Unified Static Frontend (dist/ui) ─────────────────────────────────────
  app.use("/*", serveStatic({ root: "./dist/ui" }));
  app.get("*", serveStatic({ path: "./dist/ui/index.html" }));

  app.onError((err, c) => {
    logger.error({ error: err.message, stack: err.stack }, "Unhandled server error");
    return c.json({ error: { message: "Internal server error" } }, 500);
  });

  return app;
}

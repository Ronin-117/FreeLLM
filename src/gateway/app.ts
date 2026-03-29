/**
 * src/gateway/app.ts
 *
 * The Hono application factory — fully wired for Sprint 2.
 *
 * Middleware execution order (matters a lot):
 * ──────────────────────────────────────────
 *  1. requestIdMiddleware  — assigns ID, creates child logger
 *  2. loggerMiddleware     — logs every request/response
 *  3. authMiddleware       — rejects unauthenticated requests early
 *  4. validateChatRequest  — validates body before hitting route handler
 *  5. Route handler        — thin, orchestrates adapters
 *  6. onError              — catches anything that escapes handlers
 *
 * The order is deliberate:
 *  - requestId must be first so ALL subsequent logs include the ID
 *  - logger must be before auth so we log auth failures too
 *  - auth before validate — no point validating an unauthenticated request
 *  - validate before handler — handler always receives typed data
 *
 * MNC practice: Layered defence.
 * Each middleware layer is a gate. Bad requests are rejected as early
 * as possible — minimising the work done on invalid input.
 */

import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Config } from "@/config/loader";
import type { Logger } from "@/observability/logger";
import type { ProviderAdapter } from "@/types";
import type { AppEnv } from "./types";

import { requestIdMiddleware } from "./middleware/request-id";
import { loggerMiddleware } from "./middleware/logger";
import { authMiddleware } from "./middleware/auth";
import { validateChatRequest } from "./middleware/validate";
import { createErrorHandler } from "./middleware/error-handler";
import { createChatRoutes } from "./routes/chat";
import { createModelsRoutes } from "./routes/models";

// ── Placeholder registry (replaced by real registry in Sprint 3) ───────────
// Sprint 2 gets the full HTTP plumbing working.
// Sprint 3 plugs in real adapters and the credential pool.

const PLACEHOLDER_MODELS = [
  { id: "gemini-2.0-flash", providerId: "gemini" },
  { id: "gemini-1.5-pro", providerId: "gemini" },
  { id: "gpt-4o", providerId: "gemini" },         // alias → gemini
  { id: "gpt-3.5-turbo", providerId: "gemini" },  // alias → gemini
];

function placeholderResolveModel(alias: string) {
  const model = PLACEHOLDER_MODELS.find((m) => m.id === alias);
  if (!model) return undefined;
  return { providerId: model.providerId, modelId: model.id };
}

function placeholderGetAdapter(_providerId: string): ProviderAdapter | undefined {
  // Returns undefined until Sprint 3 wires up real adapters
  return undefined;
}

// ── App factory ────────────────────────────────────────────────────────────

export function createApp(config: Config, logger: Logger) {
  const app = new Hono<AppEnv>();

  // ── Global middleware ────────────────────────────────────────────────────

  // CORS — allows browser-based clients (Open WebUI etc.) to call the gateway
  app.use(
    "*",
    cors({
      origin: config.nodeEnv === "production" ? [] : "*",
      allowMethods: ["GET", "POST", "OPTIONS"],
      allowHeaders: ["Authorization", "Content-Type", "X-Request-ID"],
      exposeHeaders: ["X-Request-ID"],
    }),
  );

  // Inject config + logger into every request context
  app.use("*", async (c, next) => {
    c.set("config", config);
    c.set("logger", logger);
    await next();
  });

  // Request ID must be set before any other logging
  app.use("*", requestIdMiddleware);

  // Log every request/response
  app.use("*", loggerMiddleware);

  // ── Public routes (no auth required) ────────────────────────────────────

  app.get("/health", (c) => {
    return c.json({
      status: "ok",
      version: "0.1.0",
      env: config.nodeEnv,
      timestamp: new Date().toISOString(),
    });
  });

  // ── OpenAI-compatible API (auth required) ────────────────────────────────

  const v1 = new Hono<AppEnv>();

  // All /v1/* routes require authentication
  v1.use("*", authMiddleware);

  // GET /v1/models
  v1.route("/models", createModelsRoutes(() => PLACEHOLDER_MODELS));

  // POST /v1/chat/completions (validate body before hitting handler)
  const chatRouter = new Hono<AppEnv>();
  chatRouter.use("*", validateChatRequest);
  chatRouter.route(
    "/",
    createChatRoutes(placeholderGetAdapter, placeholderResolveModel),
  );
  v1.route("/chat/completions", chatRouter);

  app.route("/v1", v1);

  // ── Global error handler ─────────────────────────────────────────────────
  app.onError(createErrorHandler());

  // ── 404 handler ──────────────────────────────────────────────────────────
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

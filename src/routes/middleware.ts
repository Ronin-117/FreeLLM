import { hashApiKey, readSessionFromRequest } from "@/auth/service";
import type { AppConfig } from "@/config";
import type { AppDatabase, ProjectRecord, UserRecord } from "@/db/database";
import type { Logger } from "@/logger";
import type { ProviderCircuitBreaker } from "@/router/circuit-breaker";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";

export interface AppVariables {
  config: AppConfig;
  logger: Logger;
  db: AppDatabase;
  breaker: ProviderCircuitBreaker;
  sessionSecret: string;
  requestId: string;
  clientIp: string;
  user?: UserRecord;
  project?: ProjectRecord;
}

export interface AppEnv {
  Variables: AppVariables;
}

function getEffectiveHost(c: Context): string {
  const fwdHost = c.req.header("x-forwarded-host");
  if (fwdHost) return fwdHost.split(",")[0]?.trim().toLowerCase() ?? "";
  return (c.req.header("host") ?? "").toLowerCase();
}

function verifySameOriginOnMutation(c: Context): boolean {
  const method = c.req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;

  const origin = c.req.header("origin");
  if (!origin) return true; // non-browser or same-origin tool

  try {
    const originHost = new URL(origin).host.toLowerCase();
    const expectedHost = getEffectiveHost(c);
    if (!expectedHost) return true;
    return originHost === expectedHost;
  } catch {
    return false;
  }
}

export const requireUserSession = createMiddleware<AppEnv>(async (c, next) => {
  if (!verifySameOriginOnMutation(c)) {
    return c.json({ error: { message: "Cross-origin mutation rejected" } }, 403);
  }

  const session = readSessionFromRequest(c, c.get("sessionSecret"));
  if (!session) {
    return c.json({ error: { message: "Authentication required" } }, 401);
  }

  const user = c.get("db").findUserById(session.uid);
  if (!user) {
    return c.json({ error: { message: "Session expired" } }, 401);
  }

  c.set("user", user);
  await next();
});

export const requireProjectApiKey = createMiddleware<AppEnv>(async (c, next) => {
  const authHeader = c.req.header("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return c.json(
      {
        error: {
          message: "Missing Authorization: Bearer <project_api_key> header",
          type: "authentication_error",
          code: "missing_api_key",
        },
      },
      401,
    );
  }

  const rawKey = authHeader.slice(7).trim();
  if (!rawKey) {
    return c.json(
      {
        error: {
          message: "Empty API key",
          type: "authentication_error",
          code: "invalid_api_key",
        },
      },
      401,
    );
  }

  const keyHash = hashApiKey(rawKey);
  const project = c.get("db").findProjectByApiKeyHash(keyHash);
  if (!project) {
    return c.json(
      {
        error: {
          message: "Invalid project API key",
          type: "authentication_error",
          code: "invalid_api_key",
        },
      },
      401,
    );
  }

  if (!project.enabled) {
    return c.json(
      {
        error: {
          message: `Project '${project.name}' is disabled`,
          type: "authentication_error",
          code: "project_disabled",
        },
      },
      403,
    );
  }

  c.set("project", project);
  await next();
});

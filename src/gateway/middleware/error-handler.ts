/**
 * src/gateway/middleware/error-handler.ts
 *
 * Global error handler — catches anything that escapes route handlers.
 *
 * Key fix: c.get("logger") can be undefined if the error happens before
 * the logger middleware runs (e.g. during basicAuth rejection on /admin).
 * We fall back to console.error in that case so we never crash here.
 */

import { ProviderError, RoutingError } from "@/types";
import type { Context } from "hono";
import type { AppEnv } from "../types";

export function createErrorHandler() {
  return (err: Error, c: Context<AppEnv>) => {
    // Logger may not be set yet if error happens before our middleware chain
    const logger = c.get("logger");
    const logFn = logger
      ? (obj: object, msg: string) => logger.error(obj, msg)
      : (obj: object, msg: string) => console.error(msg, obj);

    logFn(
      { error: err.message, name: err.name, stack: err.stack, event: "unhandled_error" },
      "Unhandled error in route handler",
    );

    if (err instanceof ProviderError) {
      const { status, type } = providerErrorToHttp(err.code);
      return c.json(
        { error: { message: err.message, type, code: err.code.toLowerCase(), param: null } },
        status,
      );
    }

    if (err instanceof RoutingError) {
      return c.json(
        {
          error: {
            message: err.message,
            type: "service_unavailable",
            code: err.code.toLowerCase(),
            param: null,
          },
        },
        503,
      );
    }

    return c.json(
      {
        error: {
          message: "An internal error occurred. Please try again.",
          type: "internal_server_error",
          code: "internal_error",
          param: null,
        },
      },
      500,
    );
  };
}

function providerErrorToHttp(code: string): { status: 400 | 401 | 429 | 500 | 503; type: string } {
  switch (code) {
    case "INVALID_API_KEY":
      return { status: 401, type: "authentication_error" };
    case "RATE_LIMITED":
    case "INSUFFICIENT_QUOTA":
      return { status: 429, type: "rate_limit_error" };
    case "CONTEXT_TOO_LONG":
    case "MODEL_NOT_FOUND":
      return { status: 400, type: "invalid_request_error" };
    case "PROVIDER_DOWN":
    case "TIMEOUT":
      return { status: 503, type: "service_unavailable" };
    default:
      return { status: 500, type: "api_error" };
  }
}

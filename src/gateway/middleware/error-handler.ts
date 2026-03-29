/**
 * src/gateway/middleware/error-handler.ts
 *
 * Global error handler — catches anything that escapes route handlers.
 *
 * In Hono, onError() catches unhandled exceptions from any route.
 * This is the last line of defence — if something unexpected throws,
 * this ensures the client still gets a well-formed OpenAI-compatible
 * error response, never a raw stack trace or empty 500.
 *
 * MNC practice: Never expose internal errors to clients.
 * ──────────────────────────────────────────────────────────────────
 * Raw stack traces leak:
 *   - Your file structure (security risk)
 *   - Library versions (attackers look for known CVEs)
 *   - Implementation details (helps attackers)
 *
 * Log the full error internally (with stack trace) for debugging.
 * Return only a safe, generic message to the client.
 *
 * Error taxonomy:
 *   ProviderError  → map to appropriate HTTP status
 *   RoutingError   → 503 Service Unavailable
 *   ZodError       → 400 Bad Request (shouldn't reach here, validate middleware catches first)
 *   Everything else → 500 Internal Server Error
 */

import type { Context } from "hono";
import { ProviderError, RoutingError } from "@/types";
import type { AppEnv } from "../types";

export function createErrorHandler() {
  return (err: Error, c: Context<AppEnv>) => {
    const logger = c.get("logger");

    // Always log the full error internally
    logger.error(
      {
        error: err.message,
        stack: err.stack,
        name: err.name,
        event: "unhandled_error",
      },
      "Unhandled error in route handler",
    );

    // ── ProviderError — map code to HTTP status ──────────────────────────
    if (err instanceof ProviderError) {
      const { status, type } = providerErrorToHttp(err.code);
      return c.json(
        {
          error: {
            message: err.message,
            type,
            code: err.code.toLowerCase(),
            param: null,
          },
        },
        status,
      );
    }

    // ── RoutingError — service unavailable ──────────────────────────────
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

    // ── Unknown error — safe generic response ────────────────────────────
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

// Maps our typed ProviderErrorCode to HTTP status + OpenAI error type
function providerErrorToHttp(code: string): { status: 400 | 401 | 429 | 500 | 503; type: string } {
  switch (code) {
    case "INVALID_API_KEY":
      return { status: 401, type: "authentication_error" };
    case "RATE_LIMITED":
    case "INSUFFICIENT_QUOTA":
      return { status: 429, type: "rate_limit_error" };
    case "CONTEXT_TOO_LONG":
      return { status: 400, type: "invalid_request_error" };
    case "MODEL_NOT_FOUND":
      return { status: 400, type: "invalid_request_error" };
    case "PROVIDER_DOWN":
    case "TIMEOUT":
      return { status: 503, type: "service_unavailable" };
    default:
      return { status: 500, type: "api_error" };
  }
}

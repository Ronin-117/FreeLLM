/**
 * src/gateway/middleware/auth.ts
 *
 * Bearer token authentication middleware.
 *
 * Every request to the gateway (except /health) must include:
 *   Authorization: Bearer <GATEWAY_API_KEY>
 *
 * This protects your gateway from being used by others if you
 * expose it to the internet. The key is set in your .env file.
 *
 * MNC practice: Authentication as middleware, not in route handlers.
 * ──────────────────────────────────────────────────────────────────
 * If auth logic lived in each route handler, you'd have to remember
 * to add it to every new route — and eventually someone forgets.
 *
 * As middleware applied at the router level, it's impossible to
 * forget. New routes added under /v1/ are automatically protected.
 *
 * Timing-safe comparison:
 * ────────────────────────
 * We use crypto.timingSafeEqual() instead of === for key comparison.
 * Why? String comparison (===) short-circuits on the first mismatched
 * character. An attacker can measure response times to guess the key
 * one character at a time (timing attack).
 * timingSafeEqual() always takes the same amount of time regardless
 * of where strings differ — making timing attacks impossible.
 */

import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../types";

export const authMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  const authHeader = c.req.header("Authorization");

  if (!authHeader) {
    return c.json(
      {
        error: {
          message: "Missing Authorization header. Use: Authorization: Bearer <key>",
          type: "authentication_error",
          code: "missing_authorization",
          param: null,
        },
      },
      401,
    );
  }

  if (!authHeader.startsWith("Bearer ")) {
    return c.json(
      {
        error: {
          message: "Invalid Authorization format. Use: Authorization: Bearer <key>",
          type: "authentication_error",
          code: "invalid_authorization_format",
          param: null,
        },
      },
      401,
    );
  }

  const providedKey = authHeader.slice(7); // Remove "Bearer " prefix
  const expectedKey = c.get("config").gatewayApiKey;

  // Timing-safe comparison — prevents timing attacks
  const isValid = timingSafeEqual(providedKey, expectedKey);

  if (!isValid) {
    c.get("logger").warn({ event: "auth_failure" }, "Invalid API key");
    return c.json(
      {
        error: {
          message: "Invalid API key",
          type: "authentication_error",
          code: "invalid_api_key",
          param: null,
        },
      },
      401,
    );
  }

  await next();
});

/**
 * Constant-time string comparison to prevent timing attacks.
 * Falls back gracefully if strings have different lengths.
 */
function timingSafeEqual(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);

  // Pad the shorter one — timingSafeEqual requires same length
  // We still return false for length mismatch, but do so after
  // the full comparison to avoid leaking length information
  const maxLen = Math.max(aBytes.length, bBytes.length);
  const aPadded = new Uint8Array(maxLen);
  const bPadded = new Uint8Array(maxLen);
  aPadded.set(aBytes);
  bPadded.set(bBytes);

  // This always takes the same time regardless of where bytes differ
  const equal = crypto.subtle
    ? timingSafeEqualSubtle(aPadded, bPadded)
    : slowTimingSafeEqual(aPadded, bPadded);

  // Must also check length — padding above could cause false positive
  return equal && aBytes.length === bBytes.length;
}

function slowTimingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    // biome-ignore lint/style/noNonNullAssertion: loop bounds guarantee access
    result |= a[i]! ^ b[i]!;
  }
  return result === 0;
}

// Bun provides crypto.timingSafeEqual directly
function timingSafeEqualSubtle(a: Uint8Array, b: Uint8Array): boolean {
  try {
    return crypto.timingSafeEqual(a, b);
  } catch {
    return slowTimingSafeEqual(a, b);
  }
}

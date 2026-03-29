/**
 * src/gateway/types.ts
 *
 * Hono environment type — the typed context shared across all middleware.
 *
 * Hono uses a generic type parameter (Env) to type the context object.
 * c.get("requestId") would return `unknown` without this — useless.
 * With AppEnv, c.get("requestId") returns `string` — TypeScript knows.
 *
 * Variables = what c.set() / c.get() holds throughout the request lifecycle
 *
 * MNC practice: Type your framework's extension points.
 * Every framework has places where you store request-scoped data.
 * Hono has c.set/get, Express has req.locals, Fastify has request.user.
 * Always type these — untyped context is a runtime error waiting to happen.
 */

import type { Config } from "@/config/loader";
import type { Logger } from "@/observability/logger";
import type { NormalizedRequest } from "@/types";

export type AppEnv = {
  Variables: {
    /** Unique ID for this request — set by requestIdMiddleware */
    requestId: string;

    /** Child logger with requestId bound — set by requestIdMiddleware */
    logger: Logger;

    /** Validated, typed request body — set by validateChatRequest middleware */
    validatedRequest: NormalizedRequest;

    /** The application config — set once in createApp and available everywhere */
    config: Config;
  };
};

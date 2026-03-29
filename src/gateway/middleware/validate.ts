/**
 * src/gateway/middleware/validate.ts
 *
 * Request body validation middleware for /v1/chat/completions.
 *
 * Validates the incoming request against the OpenAI schema using Zod.
 * If validation fails, returns a structured 400 error immediately —
 * the request never reaches the router or providers.
 *
 * MNC practice: Validate at the boundary, trust internally.
 * ──────────────────────────────────────────────────────────────────
 * The "boundary" is where external data enters your system (HTTP request).
 * Once it passes validation, the rest of the system receives typed,
 * guaranteed-valid data — no defensive checks needed deeper in.
 *
 * This is the same principle as the config loader: validate once at
 * the entry point, then work with typed values everywhere else.
 *
 * We use Zod's .strip() behaviour (default) which removes unknown
 * fields — so clients can send extra fields without breaking us,
 * and we don't accidentally forward unexpected fields to providers.
 */

import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AppEnv } from "../types";
import type { NormalizedRequest } from "@/types";

// ── Request schema ─────────────────────────────────────────────────────────

const ChatMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string().min(1, "Message content cannot be empty"),
  name: z.string().optional(),
});

export const ChatCompletionRequestSchema = z.object({
  model: z.string().min(1, "model is required"),
  messages: z
    .array(ChatMessageSchema)
    .min(1, "At least one message is required"),
  stream: z.boolean().optional().default(false),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.number().int().positive().optional(),
  top_p: z.number().min(0).max(1).optional(),
  stop: z.union([z.string(), z.array(z.string())]).optional(),
});

// ── Middleware ─────────────────────────────────────────────────────────────

export const validateChatRequest = createMiddleware<AppEnv>(async (c, next) => {
  let body: unknown;

  try {
    body = await c.req.json();
  } catch {
    return c.json(
      {
        error: {
          message: "Invalid JSON in request body",
          type: "invalid_request_error",
          code: "invalid_json",
          param: null,
        },
      },
      400,
    );
  }

  const result = ChatCompletionRequestSchema.safeParse(body);

  if (!result.success) {
    // Format Zod errors into OpenAI-compatible error response
    const firstIssue = result.error.issues[0];
    const param = firstIssue?.path.join(".") ?? null;
    const message = firstIssue?.message ?? "Invalid request body";

    c.get("logger").warn(
      { event: "validation_failure", issues: result.error.issues },
      "Request validation failed",
    );

    return c.json(
      {
        error: {
          message,
          type: "invalid_request_error",
          code: "invalid_request",
          param,
        },
      },
      400,
    );
  }

  // Store validated + typed request on context
  // Everything downstream gets the typed NormalizedRequest — no casting needed
  c.set("validatedRequest", result.data as NormalizedRequest);

  await next();
});

/**
 * src/gateway/routes/chat.ts
 *
 * POST /v1/chat/completions — Sprint 3: real pool manager wired in.
 *
 * The placeholder credential from Sprint 2 is now replaced with
 * pool.acquire() / pool.release() — the real multi-account system.
 *
 * The acquire/release pattern mirrors database connection pools:
 *   pool.acquire() → borrow a credential (increments active counter)
 *   pool.release() → return it with result (updates stats + circuit breaker)
 *
 * Critically, release() is called in a finally block so it ALWAYS runs —
 * even if the provider throws. This prevents "leaked" active request
 * counters that would make credentials look permanently busy.
 */

import { Hono } from "hono";
import { streamText } from "hono/streaming";
import type { AppEnv } from "../types";
import type { ProviderAdapter, NormalizedRequest, AccountCredential } from "@/types";
import type { CredentialPoolManager } from "@/pool/manager";
import type { Logger } from "@/observability/logger";

type ModelResolver = (alias: string) => { providerId: string; modelId: string } | undefined;
type AdapterGetter = (providerId: string) => ProviderAdapter | undefined;

export function createChatRoutes(
  getAdapter: AdapterGetter,
  resolveModel: ModelResolver,
  pool?: CredentialPoolManager,
) {
  const router = new Hono<AppEnv>();

  router.post("/", async (c) => {
    const logger = c.get("logger");
    const request = c.get("validatedRequest");

    // ── 1. Resolve model alias ─────────────────────────────────────────────
    const resolved = resolveModel(request.model);

    if (!resolved) {
      return c.json(
        {
          error: {
            message: `Model '${request.model}' not found. Use GET /v1/models to see available models.`,
            type: "invalid_request_error",
            code: "model_not_found",
            param: "model",
          },
        },
        404,
      );
    }

    const { providerId, modelId } = resolved;
    logger.info(
      { providerId, modelId, requestedModel: request.model, event: "model_resolved" },
      "Model resolved",
    );

    // ── 2. Get provider adapter ────────────────────────────────────────────
    const adapter = getAdapter(providerId);

    if (!adapter) {
      return c.json(
        {
          error: {
            message: `Provider '${providerId}' is not configured`,
            type: "service_unavailable",
            code: "provider_unavailable",
            param: null,
          },
        },
        503,
      );
    }

    // ── 3. Acquire credential from pool ────────────────────────────────────
    let credential: AccountCredential;

    if (pool) {
      try {
        credential = await pool.acquire(providerId);
      } catch (err) {
        logger.error({ error: String(err), providerId, event: "pool_exhausted" }, "No credentials available");
        return c.json(
          {
            error: {
              message: `No healthy credentials available for provider '${providerId}'`,
              type: "service_unavailable",
              code: "no_credentials",
              param: null,
            },
          },
          503,
        );
      }
    } else {
      // Test/stub mode — no pool configured
      credential = {
        id: "stub",
        providerId,
        label: "Stub credential",
        keys: { kind: "generic", apiKey: "" },
        circuitState: { status: "closed" },
        createdAt: new Date(),
        enabled: true,
      };
    }

    const normalizedRequest: NormalizedRequest = {
      ...request,
      model: modelId,
      _requestId: c.get("requestId"),
    };

    // ── 4. Dispatch — always release credential in finally ─────────────────
    if (normalizedRequest.stream) {
      return handleStream(c, adapter, normalizedRequest, credential, logger, pool);
    }

    return handleChat(c, adapter, normalizedRequest, credential, logger, pool);
  });

  return router;
}

// ── Non-streaming handler ──────────────────────────────────────────────────

async function handleChat(
  c: any,
  adapter: ProviderAdapter,
  request: NormalizedRequest,
  credential: AccountCredential,
  logger: Logger,
  pool?: CredentialPoolManager,
) {
  const start = Date.now();

  try {
    const response = await adapter.chat(request, credential);
    const latencyMs = Date.now() - start;

    // Release credential back to pool as successful
    await pool?.release(credential.id, {
      success: true,
      latencyMs,
      tokensUsed: response.usage.total_tokens,
    });

    logger.info(
      {
        event: "chat_complete",
        providerId: adapter.providerId,
        credentialId: credential.id,
        latencyMs,
        promptTokens: response.usage.prompt_tokens,
        completionTokens: response.usage.completion_tokens,
      },
      "Chat completion successful",
    );

    return c.json(response);
  } catch (err) {
    const latencyMs = Date.now() - start;

    // Determine if this error should trip the circuit breaker
    // Client errors (CONTEXT_TOO_LONG, MODEL_NOT_FOUND) should NOT trip —
    // they're the client's fault, not the credential's fault
    const isClientError = err instanceof Error &&
      ["CONTEXT_TOO_LONG", "MODEL_NOT_FOUND"].includes((err as any).code);

    await pool?.release(credential.id, {
      success: false,
      error: String(err),
      shouldTrip: !isClientError,
    });

    throw err; // Re-throw — error handler middleware catches it
  }
}

// ── Streaming handler ──────────────────────────────────────────────────────

async function handleStream(
  c: any,
  adapter: ProviderAdapter,
  request: NormalizedRequest,
  credential: AccountCredential,
  logger: Logger,
  pool?: CredentialPoolManager,
) {
  const start = Date.now();

  return streamText(c, async (stream) => {
    try {
      const generator = adapter.stream(request, credential);
      let chunkCount = 0;

      for await (const chunk of generator) {
        await stream.write(`data: ${JSON.stringify(chunk)}\n\n`);
        chunkCount++;
      }

      await stream.write("data: [DONE]\n\n");

      const latencyMs = Date.now() - start;
      await pool?.release(credential.id, { success: true, latencyMs });

      logger.info(
        {
          event: "stream_complete",
          providerId: adapter.providerId,
          credentialId: credential.id,
          latencyMs,
          chunkCount,
        },
        "Stream completed",
      );
    } catch (err) {
      await pool?.release(credential.id, {
        success: false,
        error: String(err),
        shouldTrip: true,
      });

      logger.error({ error: String(err), event: "stream_error" }, "Stream interrupted");
      await stream.write(
        `data: ${JSON.stringify({ error: { message: "Stream interrupted", type: "stream_error" } })}\n\n`,
      );
    }
  });
}

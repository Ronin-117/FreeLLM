/**
 * src/gateway/routes/chat.ts
 *
 * POST /v1/chat/completions — the main gateway endpoint.
 *
 * This is the route every client hits. It:
 *   1. Reads the validated request from context (middleware already parsed it)
 *   2. Resolves model aliases (e.g. "gpt-4o" → actual provider + model)
 *   3. Gets a credential from the pool
 *   4. Dispatches to the provider adapter
 *   5. Returns either a full JSON response or an SSE stream
 *
 * Streaming architecture — Server-Sent Events (SSE):
 * ────────────────────────────────────────────────────
 * When stream: true, the HTTP connection stays open. We push chunks
 * as the provider sends them. Wire format:
 *
 *   Content-Type: text/event-stream
 *
 *   data: {"id":"...","object":"chat.completion.chunk",...}\n\n
 *   data: {"id":"...","object":"chat.completion.chunk",...}\n\n
 *   data: [DONE]\n\n
 *
 * The [DONE] sentinel tells clients the stream is finished.
 * This exactly mirrors the OpenAI API — clients already handle it.
 *
 * MNC practice: Thin route handlers.
 * This handler orchestrates — calls modules — but has zero business logic.
 * It doesn't know how Gemini works or what round-robin means.
 * Those concerns live in adapters and the router respectively.
 */

import { Hono } from "hono";
import { streamText } from "hono/streaming";
import type { AppEnv } from "../types";
import type { ProviderAdapter, NormalizedRequest, AccountCredential } from "@/types";
import type { Logger } from "@/observability/logger";

type ModelResolver = (alias: string) => { providerId: string; modelId: string } | undefined;
type AdapterGetter = (providerId: string) => ProviderAdapter | undefined;

export function createChatRoutes(
  getAdapter: AdapterGetter,
  resolveModel: ModelResolver,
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
            message: `Provider '${providerId}' is not configured or available`,
            type: "service_unavailable",
            code: "provider_unavailable",
            param: null,
          },
        },
        503,
      );
    }

    // Rewrite model ID in the request to the resolved provider-specific model
    const normalizedRequest: NormalizedRequest = {
      ...request,
      model: modelId,
      _requestId: c.get("requestId"),
    };

    // ── 3. Credential placeholder (pool manager arrives in Sprint 3) ───────
    // The shape is correct — Sprint 3 replaces this with real pool.acquire()
    const credential: AccountCredential = {
      id: "sprint3-placeholder",
      providerId,
      label: "Placeholder credential",
      keys: { kind: "generic", apiKey: "will-be-replaced-in-sprint-3" },
      circuitState: { status: "closed" },
      createdAt: new Date(),
      enabled: true,
    };

    // ── 4. Dispatch ────────────────────────────────────────────────────────
    if (normalizedRequest.stream) {
      return handleStream(c, adapter, normalizedRequest, credential, logger);
    }

    return handleChat(c, adapter, normalizedRequest, credential, logger);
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
) {
  const start = Date.now();
  const response = await adapter.chat(request, credential);
  const latencyMs = Date.now() - start;

  logger.info(
    {
      event: "chat_complete",
      providerId: adapter.providerId,
      latencyMs,
      promptTokens: response.usage.prompt_tokens,
      completionTokens: response.usage.completion_tokens,
    },
    "Chat completion successful",
  );

  return c.json(response);
}

// ── Streaming handler ──────────────────────────────────────────────────────

async function handleStream(
  c: any,
  adapter: ProviderAdapter,
  request: NormalizedRequest,
  credential: AccountCredential,
  logger: Logger,
) {
  const start = Date.now();

  return streamText(c, async (stream) => {
    try {
      const generator = adapter.stream(request, credential);
      let chunkCount = 0;

      for await (const chunk of generator) {
        // SSE wire format: each event is "data: <json>\n\n"
        await stream.write(`data: ${JSON.stringify(chunk)}\n\n`);
        chunkCount++;
      }

      // OpenAI SSE termination sentinel
      await stream.write("data: [DONE]\n\n");

      logger.info(
        {
          event: "stream_complete",
          providerId: adapter.providerId,
          latencyMs: Date.now() - start,
          chunkCount,
        },
        "Stream completed",
      );
    } catch (err) {
      // Headers already sent — cannot change status code.
      // Send an in-band error event and close the stream.
      logger.error({ error: String(err), event: "stream_error" }, "Stream interrupted");
      await stream.write(
        `data: ${JSON.stringify({
          error: { message: "Stream interrupted", type: "stream_error" },
        })}\n\n`,
      );
    }
  });
}

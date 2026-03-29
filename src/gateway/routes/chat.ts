/**
 * src/gateway/routes/chat.ts
 *
 * POST /v1/chat/completions — Sprint 4: quota ledger integrated.
 *
 * After each request (success or failure), we call ledger.record()
 * to persist the usage event. This feeds the admin dashboard and
 * the cost-aware routing strategy.
 *
 * The ledger call is fire-and-forget inside a try/catch — a DB write
 * failure must never cause a request to fail from the client's view.
 */

import { Hono } from "hono";
import { streamText } from "hono/streaming";
import type { AppEnv } from "../types";
import type { ProviderAdapter, NormalizedRequest, AccountCredential, NormalizedResponse } from "@/types";
import type { CredentialPoolManager } from "@/pool/manager";
import type { QuotaLedger } from "@/quota/ledger";
import type { Logger } from "@/observability/logger";

type ModelResolver = (alias: string) => { providerId: string; modelId: string } | undefined;
type AdapterGetter = (providerId: string) => ProviderAdapter | undefined;

export function createChatRoutes(
  getAdapter: AdapterGetter,
  resolveModel: ModelResolver,
  pool?: CredentialPoolManager,
  ledger?: QuotaLedger,
) {
  const router = new Hono<AppEnv>();

  router.post("/", async (c) => {
    const logger = c.get("logger");
    const request = c.get("validatedRequest");

    // ── 1. Resolve model ───────────────────────────────────────────────────
    const resolved = resolveModel(request.model);
    if (!resolved) {
      return c.json({
        error: {
          message: `Model '${request.model}' not found. Use GET /v1/models to see available models.`,
          type: "invalid_request_error",
          code: "model_not_found",
          param: "model",
        },
      }, 404);
    }

    const { providerId, modelId } = resolved;
    logger.info({ providerId, modelId, requestedModel: request.model, event: "model_resolved" }, "Model resolved");

    // ── 2. Get adapter ─────────────────────────────────────────────────────
    const adapter = getAdapter(providerId);
    if (!adapter) {
      return c.json({
        error: {
          message: `Provider '${providerId}' is not configured`,
          type: "service_unavailable",
          code: "provider_unavailable",
          param: null,
        },
      }, 503);
    }

    // ── 3. Acquire credential ──────────────────────────────────────────────
    let credential: AccountCredential;
    if (pool) {
      try {
        credential = await pool.acquire(providerId);
      } catch (err) {
        logger.error({ error: String(err), providerId, event: "pool_exhausted" }, "No credentials available");
        return c.json({
          error: {
            message: `No healthy credentials available for '${providerId}'`,
            type: "service_unavailable",
            code: "no_credentials",
            param: null,
          },
        }, 503);
      }
    } else {
      credential = {
        id: "stub",
        providerId,
        label: "Stub",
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

    // ── 4. Dispatch ────────────────────────────────────────────────────────
    if (normalizedRequest.stream) {
      return handleStream(c, adapter, normalizedRequest, credential, logger, pool, ledger);
    }
    return handleChat(c, adapter, normalizedRequest, credential, logger, pool, ledger);
  });

  return router;
}

// ── Non-streaming ──────────────────────────────────────────────────────────

async function handleChat(
  c: any,
  adapter: ProviderAdapter,
  request: NormalizedRequest,
  credential: AccountCredential,
  logger: Logger,
  pool?: CredentialPoolManager,
  ledger?: QuotaLedger,
) {
  const start = Date.now();
  let response: NormalizedResponse;

  try {
    response = await adapter.chat(request, credential);
    const latencyMs = Date.now() - start;

    await pool?.release(credential.id, {
      success: true,
      latencyMs,
      tokensUsed: response.usage.total_tokens,
    });

    // Record usage — fire and forget, never throws
    void ledger?.record({
      credentialId: credential.id,
      providerId: adapter.providerId,
      modelId: request.model,
      requestId: request._requestId,
      promptTokens: response.usage.prompt_tokens,
      completionTokens: response.usage.completion_tokens,
      totalTokens: response.usage.total_tokens,
      latencyMs,
      success: true,
      streaming: false,
    });

    logger.info({
      event: "chat_complete",
      providerId: adapter.providerId,
      credentialId: credential.id,
      latencyMs,
      totalTokens: response.usage.total_tokens,
    }, "Chat completion successful");

    return c.json(response);
  } catch (err) {
    const latencyMs = Date.now() - start;
    const isClientError = err instanceof Error &&
      ["CONTEXT_TOO_LONG", "MODEL_NOT_FOUND"].includes((err as any).code);

    await pool?.release(credential.id, {
      success: false,
      error: String(err),
      shouldTrip: !isClientError,
    });

    void ledger?.record({
      credentialId: credential.id,
      providerId: adapter.providerId,
      modelId: request.model,
      requestId: request._requestId,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      latencyMs,
      success: false,
      errorCode: (err as any).code ?? "UNKNOWN",
      streaming: false,
    });

    throw err;
  }
}

// ── Streaming ──────────────────────────────────────────────────────────────

async function handleStream(
  c: any,
  adapter: ProviderAdapter,
  request: NormalizedRequest,
  credential: AccountCredential,
  logger: Logger,
  pool?: CredentialPoolManager,
  ledger?: QuotaLedger,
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
      void ledger?.record({
        credentialId: credential.id,
        providerId: adapter.providerId,
        modelId: request.model,
        requestId: request._requestId,
        promptTokens: 0,
        completionTokens: chunkCount, // approximate
        totalTokens: chunkCount,
        latencyMs,
        success: true,
        streaming: true,
      });

      logger.info({
        event: "stream_complete",
        providerId: adapter.providerId,
        credentialId: credential.id,
        latencyMs,
        chunkCount,
      }, "Stream completed");
    } catch (err) {
      const latencyMs = Date.now() - start;
      await pool?.release(credential.id, { success: false, error: String(err), shouldTrip: true });
      void ledger?.record({
        credentialId: credential.id,
        providerId: adapter.providerId,
        modelId: request.model,
        requestId: request._requestId,
        promptTokens: 0, completionTokens: 0, totalTokens: 0,
        latencyMs, success: false, errorCode: "STREAM_INTERRUPTED", streaming: true,
      });
      logger.error({ error: String(err), event: "stream_error" }, "Stream interrupted");
      await stream.write(`data: ${JSON.stringify({ error: { message: "Stream interrupted" } })}\n\n`);
    }
  });
}

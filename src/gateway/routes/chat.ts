/**
 * src/gateway/routes/chat.ts
 *
 * POST /v1/chat/completions — with cross-provider fallback.
 *
 * When a model resolves to a capability group, we try each provider
 * in order until one succeeds. This means:
 *   - Gemini rate-limited? → automatically falls back to OpenRouter
 *   - OpenRouter circuit open? → falls back to Grok
 *   - All providers exhausted? → return 503
 *
 * The fallback is transparent to the client — they just see a response.
 */

import type { Logger } from "@/observability/logger";
import type { CredentialPoolManager } from "@/pool/manager";
import type { QuotaLedger } from "@/quota/ledger";
import type { AccountCredential, NormalizedRequest, ProviderAdapter } from "@/types";
import { RoutingError } from "@/types";
import { Hono } from "hono";
import { streamText } from "hono/streaming";
import type { AppEnv } from "../types";

interface ModelCandidate {
  providerId: string;
  modelId: string;
}

type AdapterGetter = (providerId: string) => ProviderAdapter | undefined;
type ModelResolver = (alias: string) => ModelCandidate[];

export function createChatRoutes(
  getAdapter: AdapterGetter,
  resolveModelWithFallbacks: ModelResolver,
  pool?: CredentialPoolManager,
  ledger?: QuotaLedger,
) {
  const router = new Hono<AppEnv>();

  router.post("/", async (c) => {
    const logger = c.get("logger");
    const request = c.get("validatedRequest");

    // Resolve to ordered list of candidates (capability group)
    const candidates = resolveModelWithFallbacks(request.model);

    if (candidates.length === 0) {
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

    // Try each candidate in order until one succeeds
    const errors: string[] = [];

    for (const candidate of candidates) {
      const { providerId, modelId } = candidate;
      const adapter = getAdapter(providerId);

      if (!adapter) {
        errors.push(`${providerId}: adapter not configured`);
        continue;
      }

      // Try to acquire a credential from the pool
      let credential: AccountCredential;
      if (pool) {
        try {
          credential = await pool.acquire(providerId);
        } catch (err) {
          // Pool exhausted or circuit open for this provider — try next
          const reason = err instanceof RoutingError ? err.message : String(err);
          errors.push(`${providerId}: ${reason}`);
          logger.debug(
            { providerId, reason, event: "provider_skipped" },
            "Skipping provider — trying fallback",
          );
          continue;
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

      if (candidates.length > 1 && providerId !== candidates[0]?.providerId) {
        logger.info(
          {
            originalModel: request.model,
            usingProvider: providerId,
            usingModel: modelId,
            event: "provider_fallback",
          },
          "Using fallback provider",
        );
      } else {
        logger.info(
          { providerId, modelId, requestedModel: request.model, event: "model_resolved" },
          "Model resolved",
        );
      }

      // Dispatch to this provider
      if (normalizedRequest.stream) {
        return handleStream(c, adapter, normalizedRequest, credential, logger, pool, ledger);
      }
      return handleChat(c, adapter, normalizedRequest, credential, logger, pool, ledger);
    }

    // All candidates failed
    logger.error(
      { requestedModel: request.model, errors, event: "all_providers_failed" },
      "All providers failed",
    );
    return c.json(
      {
        error: {
          message: `No healthy provider available for '${request.model}'. Tried: ${errors.join("; ")}`,
          type: "service_unavailable",
          code: "no_healthy_provider",
          param: null,
        },
      },
      503,
    );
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
  try {
    const response = await adapter.chat(request, credential);
    const latencyMs = Date.now() - start;

    await pool?.release(credential.id, {
      success: true,
      latencyMs,
      tokensUsed: response.usage.total_tokens,
    });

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

    logger.info(
      {
        event: "chat_complete",
        providerId: adapter.providerId,
        credentialId: credential.id,
        latencyMs,
        totalTokens: response.usage.total_tokens,
      },
      "Chat completion successful",
    );

    return c.json(response);
  } catch (err) {
    const latencyMs = Date.now() - start;
    const isClientError =
      err instanceof Error && ["CONTEXT_TOO_LONG", "MODEL_NOT_FOUND"].includes((err as any).code);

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
        completionTokens: chunkCount,
        totalTokens: chunkCount,
        latencyMs,
        success: true,
        streaming: true,
      });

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
      const latencyMs = Date.now() - start;
      await pool?.release(credential.id, { success: false, error: String(err), shouldTrip: true });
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
        errorCode: "STREAM_INTERRUPTED",
        streaming: true,
      });
      logger.error({ error: String(err), event: "stream_error" }, "Stream interrupted");
      await stream.write(
        `data: ${JSON.stringify({ error: { message: "Stream interrupted" } })}\n\n`,
      );
    }
  });
}

import type { AppDatabase, ProjectRecord } from "@/db/database";
import type { Logger } from "@/logger";
import {
  type ChatCompletionResponse,
  type ChatRequest,
  type StreamChunk,
  UpstreamError,
  dispatchChat,
  dispatchStream,
} from "@/providers/adapters";
import type { LoadLevel, QualityTier } from "@/providers/catalog";
import type { ProviderCircuitBreaker } from "./circuit-breaker";
import { type RouteCandidate, buildRoutingPlan } from "./planner";

export interface RouteMeta {
  providerId: string;
  providerName: string;
  modelId: string;
  fallbackDepth: number;
  latencyMs: number;
  attempts: Array<{ providerId: string; modelId: string; error?: string }>;
}

export class NoHealthyRouteError extends Error {
  constructor(
    message: string,
    public readonly attempts: Array<{ providerId: string; modelId: string; error?: string }>,
  ) {
    super(message);
    this.name = "NoHealthyRouteError";
  }
}

function getEffectiveAttemptTimeout(
  configuredTimeoutMs: number,
  qualityTier: QualityTier,
  streaming: boolean,
): number {
  if (streaming) {
    // Streaming timeout only governs initial HTTP response headers / TTFB, not total token stream duration
    return qualityTier === "high"
      ? Math.min(configuredTimeoutMs, 25_000)
      : Math.min(configuredTimeoutMs, 12_000);
  }
  if (qualityTier === "fast") return Math.min(configuredTimeoutMs, 15_000);
  if (qualityTier === "balanced") return Math.min(configuredTimeoutMs, 25_000);
  // High quality lets deep reasoning models finish thinking without premature cutoff
  return configuredTimeoutMs;
}

export async function executeChatRoute(params: {
  db: AppDatabase;
  breaker: ProviderCircuitBreaker;
  logger: Logger;
  timeoutMs: number;
  totalBudgetMs?: number;
  request: ChatRequest;
  project: Pick<ProjectRecord, "id" | "name" | "loadLevel" | "qualityTier">;
}): Promise<{ response: ChatCompletionResponse; meta: RouteMeta }> {
  const { db, breaker, logger, timeoutMs, totalBudgetMs, request, project } = params;
  const providers = db.listProviders();

  let candidates = buildRoutingPlan({
    qualityTier: project.qualityTier,
    loadLevel: project.loadLevel,
    providers,
    breaker,
    requestedModel: request.model,
  });

  // If all circuits are open, allow probing configured candidates as a last resort
  if (candidates.length === 0) {
    candidates = buildRoutingPlan({
      qualityTier: project.qualityTier,
      loadLevel: project.loadLevel,
      providers,
      breaker,
      requestedModel: request.model,
      includeOpenCircuits: true,
    });
  }

  if (candidates.length === 0) {
    throw new NoHealthyRouteError(
      `No configured providers available for quality='${project.qualityTier}'. Add a provider API key in Providers.`,
      [],
    );
  }

  const routeStartMs = Date.now();
  const basePerHopMs = getEffectiveAttemptTimeout(timeoutMs, project.qualityTier, false);
  const deadlineMs = totalBudgetMs ? routeStartMs + totalBudgetMs : null;
  const attempts: Array<{ providerId: string; modelId: string; error?: string }> = [];

  for (let idx = 0; idx < candidates.length; idx++) {
    const candidate = candidates[idx];
    if (!candidate) continue;

    let attemptTimeoutMs = basePerHopMs;
    if (deadlineMs !== null) {
      const remaining = deadlineMs - Date.now();
      if (remaining < 400) break;
      attemptTimeoutMs = Math.min(basePerHopMs, remaining);
    }

    const start = Date.now();
    try {
      const response = await dispatchChat(candidate, request, attemptTimeoutMs);
      const latencyMs = Date.now() - start;
      const totalLatencyMs = Date.now() - routeStartMs;

      breaker.recordSuccess(candidate.providerId, latencyMs, candidate.modelId);
      attempts.push({ providerId: candidate.providerId, modelId: candidate.modelId });

      db.recordRequestLog({
        projectId: project.id,
        projectName: project.name,
        providerId: candidate.providerId,
        modelId: candidate.modelId,
        qualityTier: project.qualityTier,
        loadLevel: project.loadLevel,
        fallbackDepth: idx,
        promptTokens: response.usage.prompt_tokens,
        completionTokens: response.usage.completion_tokens,
        totalTokens: response.usage.total_tokens,
        latencyMs,
        success: true,
        streaming: false,
      });

      logger.info(
        {
          event: "route_success",
          providerId: candidate.providerId,
          modelId: candidate.modelId,
          fallbackDepth: idx,
          latencyMs,
        },
        "Routed chat completion",
      );

      return {
        response,
        meta: {
          providerId: candidate.providerId,
          providerName: candidate.providerName,
          modelId: candidate.modelId,
          fallbackDepth: idx,
          latencyMs: totalLatencyMs,
          attempts,
        },
      };
    } catch (err) {
      const latencyMs = Date.now() - start;
      const upErr =
        err instanceof UpstreamError
          ? err
          : new UpstreamError("UPSTREAM_ERROR", String(err), 502);

      const immediateTrip =
        upErr.code === "RATE_LIMITED" ||
        upErr.code === "INVALID_API_KEY" ||
        upErr.code === "PAYMENT_REQUIRED";

      breaker.recordFailure(candidate.providerId, upErr.message, {
        modelId: candidate.modelId,
        code: upErr.code,
        immediateTrip,
        retryAfterMs: upErr.retryAfterMs,
        latencyMs,
      });

      attempts.push({
        providerId: candidate.providerId,
        modelId: candidate.modelId,
        error: upErr.message,
      });

      db.recordRequestLog({
        projectId: project.id,
        projectName: project.name,
        providerId: candidate.providerId,
        modelId: candidate.modelId,
        qualityTier: project.qualityTier,
        loadLevel: project.loadLevel,
        fallbackDepth: idx,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        latencyMs,
        success: false,
        errorCode: upErr.code,
        errorMessage: upErr.message,
        streaming: false,
      });

      logger.warn(
        {
          event: "route_fallback",
          providerId: candidate.providerId,
          modelId: candidate.modelId,
          code: upErr.code,
          latencyMs,
          attempt: idx + 1,
          totalCandidates: candidates.length,
        },
        "Provider failed, advancing fallback chain",
      );
    }
  }

  throw new NoHealthyRouteError(
    `All ${candidates.length} route candidates failed for quality='${project.qualityTier}' (${project.loadLevel} load).`,
    attempts,
  );
}

export interface StreamStartResult {
  candidate: RouteCandidate;
  fallbackDepth: number;
  firstChunk: StreamChunk;
  rest: AsyncGenerator<StreamChunk, void, unknown>;
  startMs: number;
  attempts: Array<{ providerId: string; modelId: string; error?: string }>;
}

/**
 * Starts streaming by probing candidates until one produces a first chunk cleanly.
 * If the primary fails before emitting tokens, transparently switches to the next fallback.
 */
export async function startStreamRoute(params: {
  db: AppDatabase;
  breaker: ProviderCircuitBreaker;
  logger: Logger;
  timeoutMs: number;
  totalBudgetMs?: number;
  request: ChatRequest;
  project: { id: string | null; name: string; loadLevel: LoadLevel; qualityTier: QualityTier };
}): Promise<StreamStartResult> {
  const { db, breaker, logger, timeoutMs, totalBudgetMs, request, project } = params;
  const providers = db.listProviders();

  let candidates = buildRoutingPlan({
    qualityTier: project.qualityTier,
    loadLevel: project.loadLevel,
    providers,
    breaker,
    requestedModel: request.model,
  });

  if (candidates.length === 0) {
    candidates = buildRoutingPlan({
      qualityTier: project.qualityTier,
      loadLevel: project.loadLevel,
      providers,
      breaker,
      requestedModel: request.model,
      includeOpenCircuits: true,
    });
  }

  if (candidates.length === 0) {
    throw new NoHealthyRouteError(
      `No configured providers available for quality='${project.qualityTier}'. Add a provider API key in Providers.`,
      [],
    );
  }

  const routeStartMs = Date.now();
  const baseStreamTimeoutMs = getEffectiveAttemptTimeout(timeoutMs, project.qualityTier, true);
  const deadlineMs = totalBudgetMs ? routeStartMs + totalBudgetMs : null;
  const attempts: Array<{ providerId: string; modelId: string; error?: string }> = [];

  for (let idx = 0; idx < candidates.length; idx++) {
    const candidate = candidates[idx];
    if (!candidate) continue;

    let streamTimeoutMs = baseStreamTimeoutMs;
    if (deadlineMs !== null) {
      const remaining = deadlineMs - Date.now();
      if (remaining < 400) break;
      streamTimeoutMs = Math.min(baseStreamTimeoutMs, remaining);
    }

    const startMs = Date.now();
    const generator = dispatchStream(candidate, request, streamTimeoutMs);

    try {
      const first = await generator.next();
      if (first.done) {
        throw new UpstreamError("EMPTY_STREAM", "Provider closed stream without output", 502);
      }
      attempts.push({ providerId: candidate.providerId, modelId: candidate.modelId });
      return {
        candidate,
        fallbackDepth: idx,
        firstChunk: first.value,
        rest: generator,
        startMs,
        attempts,
      };
    } catch (err) {
      await generator.return?.().catch(() => {});
      const latencyMs = Date.now() - startMs;
      const upErr =
        err instanceof UpstreamError
          ? err
          : new UpstreamError("STREAM_ERROR", String(err), 502);

      const immediateTrip =
        upErr.code === "RATE_LIMITED" ||
        upErr.code === "INVALID_API_KEY" ||
        upErr.code === "PAYMENT_REQUIRED";

      breaker.recordFailure(candidate.providerId, upErr.message, {
        modelId: candidate.modelId,
        code: upErr.code,
        immediateTrip,
        retryAfterMs: upErr.retryAfterMs,
        latencyMs,
      });

      attempts.push({
        providerId: candidate.providerId,
        modelId: candidate.modelId,
        error: upErr.message,
      });

      db.recordRequestLog({
        projectId: project.id,
        projectName: project.name,
        providerId: candidate.providerId,
        modelId: candidate.modelId,
        qualityTier: project.qualityTier,
        loadLevel: project.loadLevel,
        fallbackDepth: idx,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        latencyMs,
        success: false,
        errorCode: upErr.code,
        errorMessage: upErr.message,
        streaming: true,
      });

      logger.warn(
        {
          event: "stream_fallback",
          providerId: candidate.providerId,
          modelId: candidate.modelId,
          code: upErr.code,
          latencyMs,
        },
        "Stream open failed, trying next fallback",
      );
    }
  }

  throw new NoHealthyRouteError(
    `All ${candidates.length} route candidates failed for quality='${project.qualityTier}'.`,
    attempts,
  );
}

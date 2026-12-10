import type { ChatRequest } from "@/providers/adapters";
import { type LoadLevel, PROVIDER_CATALOG, type QualityTier } from "@/providers/catalog";
import { NoHealthyRouteError, executeChatRoute, startStreamRoute } from "@/router/executor";
import { Hono } from "hono";
import { streamText } from "hono/streaming";
import { z } from "zod";
import { type AppEnv, requireProjectApiKey } from "./middleware";

const ContentPartSchema = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("text"), text: z.string() }).passthrough(),
    z
      .object({
        type: z.literal("image_url"),
        image_url: z
          .object({
            url: z.string().min(1),
            detail: z.string().nullish(),
          })
          .passthrough(),
      })
      .passthrough(),
  ])
  .or(
    z
      .object({
        type: z.string(),
        text: z.string().optional(),
      })
      .passthrough(),
  );

const ToolCallSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("function"),
    function: z.object({
      name: z.string().min(1),
      arguments: z.string(),
    }),
  })
  .passthrough();

const MessageSchema = z
  .object({
    role: z.enum(["system", "developer", "user", "assistant", "tool"]),
    content: z.union([z.string(), z.array(ContentPartSchema), z.null()]).optional(),
    name: z.string().nullish(),
    tool_call_id: z.string().nullish(),
    tool_calls: z.array(ToolCallSchema).nullish(),
  })
  .passthrough()
  .refine(
    (m) => {
      if (m.role === "assistant" && m.tool_calls && m.tool_calls.length > 0) return true;
      if (m.role === "tool" && typeof m.content === "string") return true;
      if (typeof m.content === "string") return m.content.length > 0;
      if (Array.isArray(m.content)) return m.content.length > 0;
      return false;
    },
    { message: "Message content cannot be empty unless assistant includes tool_calls" },
  );

const ToolDefinitionSchema = z
  .object({
    type: z.literal("function"),
    function: z.object({
      name: z.string().min(1),
      description: z.string().nullish(),
      parameters: z.record(z.unknown()).nullish(),
    }),
  })
  .passthrough();

const ChatCompletionSchema = z
  .object({
    model: z.string().min(1).nullish(),
    messages: z.array(MessageSchema).min(1, "At least one message is required"),
    stream: z.boolean().nullish(),
    stream_options: z.object({ include_usage: z.boolean().nullish() }).nullish(),
    temperature: z.number().min(0).max(2).nullish(),
    max_tokens: z.number().int().positive().nullish(),
    max_completion_tokens: z.number().int().positive().nullish(),
    top_p: z.number().min(0).max(1).nullish(),
    stop: z.union([z.string(), z.array(z.string())]).nullish(),
    seed: z.number().int().nullish(),
    presence_penalty: z.number().min(-2).max(2).nullish(),
    frequency_penalty: z.number().min(-2).max(2).nullish(),
    tools: z.array(ToolDefinitionSchema).nullish(),
    tool_choice: z
      .union([
        z.enum(["none", "auto", "required"]),
        z.object({
          type: z.literal("function"),
          function: z.object({ name: z.string().min(1) }),
        }),
      ])
      .nullish(),
    response_format: z
      .object({
        type: z.enum(["text", "json_object", "json_schema"]),
        json_schema: z
          .object({
            name: z.string().nullish(),
            description: z.string().nullish(),
            strict: z.boolean().nullish(),
            schema: z.record(z.unknown()).nullish(),
          })
          .nullish(),
      })
      .nullish(),
  })
  .passthrough();

type ParsedChatBody = z.infer<typeof ChatCompletionSchema>;

function normalizeChatRequest(data: ParsedChatBody): ChatRequest {
  return {
    model: data.model ?? "auto",
    messages: data.messages.map((m) => ({
      role: m.role,
      content: m.content === undefined ? undefined : (m.content as ChatRequest["messages"][number]["content"]),
      name: m.name ?? undefined,
      tool_call_id: m.tool_call_id ?? undefined,
      tool_calls: m.tool_calls ?? undefined,
    })),
    stream: data.stream ?? false,
    stream_options: data.stream_options
      ? { include_usage: data.stream_options.include_usage ?? undefined }
      : undefined,
    temperature: data.temperature ?? undefined,
    max_tokens: data.max_tokens ?? undefined,
    max_completion_tokens: data.max_completion_tokens ?? undefined,
    top_p: data.top_p ?? undefined,
    stop: data.stop ?? undefined,
    seed: data.seed ?? undefined,
    presence_penalty: data.presence_penalty ?? undefined,
    frequency_penalty: data.frequency_penalty ?? undefined,
    tools: data.tools
      ? data.tools.map((t) => ({
          type: t.type,
          function: {
            name: t.function.name,
            description: t.function.description ?? undefined,
            parameters: t.function.parameters ?? undefined,
          },
        }))
      : undefined,
    tool_choice: data.tool_choice ?? undefined,
    response_format: data.response_format
      ? {
          type: data.response_format.type,
          json_schema: data.response_format.json_schema
            ? {
                name: data.response_format.json_schema.name ?? undefined,
                description: data.response_format.json_schema.description ?? undefined,
                strict: data.response_format.json_schema.strict ?? undefined,
                schema: data.response_format.json_schema.schema ?? undefined,
              }
            : undefined,
        }
      : undefined,
  };
}

function resolveLoadOverride(raw: string | undefined, fallback: LoadLevel): LoadLevel {
  const val = raw?.trim().toLowerCase();
  if (val === "low" || val === "medium" || val === "high") return val;
  return fallback;
}

function resolveQualityOverride(raw: string | undefined, fallback: QualityTier): QualityTier {
  const val = raw?.trim().toLowerCase();
  if (val === "high" || val === "balanced" || val === "fast") return val;
  return fallback;
}

function resolveTotalBudgetOverride(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.min(Math.max(parsed, 2000), 120_000);
}

export function createV1Routes() {
  const router = new Hono<AppEnv>();
  router.use("*", requireProjectApiKey);

  router.get("/models", (c) => {
    const project = c.get("project");
    if (!project) return c.json({ error: { message: "Unauthorized" } }, 401);

    const db = c.get("db");
    const configuredIds = new Set(
      db
        .listProviders()
        .filter((p) => p.enabled && (p.providerId === "ollama" ? Boolean(p.baseUrl) : Boolean(p.apiKey)))
        .map((p) => p.providerId),
    );

    const now = Math.floor(Date.now() / 1000);
    const data: Array<{ id: string; object: "model"; created: number; owned_by: string }> = [
      { id: "auto", object: "model", created: now, owned_by: "router" },
    ];

    for (const def of PROVIDER_CATALOG) {
      if (!configuredIds.has(def.id)) continue;
      for (const modelId of def.modelsByQuality[project.qualityTier]) {
        data.push({
          id: `${def.id}:${modelId}`,
          object: "model",
          created: now,
          owned_by: def.id,
        });
      }
    }

    return c.json({ object: "list", data });
  });

  router.post("/chat/completions", async (c) => {
    const project = c.get("project");
    if (!project) return c.json({ error: { message: "Unauthorized" } }, 401);

    const body = await c.req.json().catch(() => null);
    if (!body) {
      return c.json(
        {
          error: {
            message: "Invalid JSON body",
            type: "invalid_request_error",
            code: "invalid_json",
          },
        },
        400,
      );
    }

    const parsed = ChatCompletionSchema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json(
        {
          error: {
            message: issue?.message ?? "Invalid request body",
            type: "invalid_request_error",
            code: "invalid_request",
            param: issue?.path.join(".") ?? null,
          },
        },
        400,
      );
    }

    const chatRequest = normalizeChatRequest(parsed.data);
    const effectiveProject = {
      ...project,
      loadLevel: resolveLoadOverride(c.req.header("x-router-load"), project.loadLevel),
      qualityTier: resolveQualityOverride(c.req.header("x-router-quality"), project.qualityTier),
    };

    const db = c.get("db");
    const breaker = c.get("breaker");
    const logger = c.get("logger");
    const timeoutMs = c.get("config").requestTimeoutMs;
    const totalBudgetMs = resolveTotalBudgetOverride(c.req.header("x-router-timeout-ms"));

    if (!chatRequest.stream) {
      try {
        const result = await executeChatRoute({
          db,
          breaker,
          logger,
          timeoutMs,
          totalBudgetMs,
          request: chatRequest,
          project: effectiveProject,
        });

        c.header("X-Router-Provider", result.meta.providerId);
        c.header("X-Router-Model", result.meta.modelId);
        c.header("X-Router-Fallback-Depth", String(result.meta.fallbackDepth));
        c.header("X-Router-Attempts", String(result.meta.attempts.length));
        c.header("X-Router-Latency-Ms", String(result.meta.latencyMs));
        return c.json(result.response);
      } catch (err) {
        if (err instanceof NoHealthyRouteError) {
          return c.json(
            {
              error: {
                message: err.message,
                type: "service_unavailable",
                code: "no_healthy_route",
                attempts: err.attempts,
              },
            },
            503,
          );
        }
        return c.json(
          {
            error: {
              message: "Internal router error",
              type: "internal_server_error",
              code: "internal_error",
            },
          },
          500,
        );
      }
    }

    try {
      const routeStartMs = Date.now();
      const started = await startStreamRoute({
        db,
        breaker,
        logger,
        timeoutMs,
        totalBudgetMs,
        request: chatRequest,
        project: effectiveProject,
      });

      c.header("X-Router-Provider", started.candidate.providerId);
      c.header("X-Router-Model", started.candidate.modelId);
      c.header("X-Router-Fallback-Depth", String(started.fallbackDepth));
      c.header("X-Router-Attempts", String(started.attempts.length));
      c.header("X-Router-Latency-Ms", String(Date.now() - routeStartMs));

      return streamText(c, async (stream) => {
        let chunkCount = 0;
        let promptTokens = started.firstChunk.usage?.prompt_tokens ?? 0;
        let completionTokens = started.firstChunk.usage?.completion_tokens ?? 0;
        let totalTokens = started.firstChunk.usage?.total_tokens ?? 0;

        try {
          await stream.write(`data: ${JSON.stringify(started.firstChunk)}\n\n`);
          chunkCount++;

          for await (const chunk of started.rest) {
            if (chunk.usage) {
              promptTokens = chunk.usage.prompt_tokens;
              completionTokens = chunk.usage.completion_tokens;
              totalTokens = chunk.usage.total_tokens;
            }
            await stream.write(`data: ${JSON.stringify(chunk)}\n\n`);
            chunkCount++;
          }

          await stream.write("data: [DONE]\n\n");
          const latencyMs = Date.now() - started.startMs;
          breaker.recordSuccess(started.candidate.providerId, latencyMs, started.candidate.modelId);

          db.recordRequestLog({
            projectId: effectiveProject.id,
            projectName: effectiveProject.name,
            providerId: started.candidate.providerId,
            modelId: started.candidate.modelId,
            qualityTier: effectiveProject.qualityTier,
            loadLevel: effectiveProject.loadLevel,
            fallbackDepth: started.fallbackDepth,
            promptTokens,
            completionTokens: completionTokens || chunkCount,
            totalTokens: totalTokens || chunkCount,
            latencyMs,
            success: true,
            streaming: true,
          });
        } catch (err) {
          const latencyMs = Date.now() - started.startMs;
          breaker.recordFailure(started.candidate.providerId, String(err), {
            modelId: started.candidate.modelId,
            code: "STREAM_INTERRUPTED",
            latencyMs,
          });
          db.recordRequestLog({
            projectId: effectiveProject.id,
            projectName: effectiveProject.name,
            providerId: started.candidate.providerId,
            modelId: started.candidate.modelId,
            qualityTier: effectiveProject.qualityTier,
            loadLevel: effectiveProject.loadLevel,
            fallbackDepth: started.fallbackDepth,
            promptTokens,
            completionTokens: completionTokens || chunkCount,
            totalTokens: totalTokens || chunkCount,
            latencyMs,
            success: false,
            errorCode: "STREAM_INTERRUPTED",
            errorMessage: String(err),
            streaming: true,
          });
          await stream.write(
            `data: ${JSON.stringify({ error: { message: "Stream interrupted" } })}\n\n`,
          );
        }
      });
    } catch (err) {
      if (err instanceof NoHealthyRouteError) {
        return c.json(
          {
            error: {
              message: err.message,
              type: "service_unavailable",
              code: "no_healthy_route",
              attempts: err.attempts,
            },
          },
          503,
        );
      }
      return c.json(
        {
          error: {
            message: "Internal router error",
            type: "internal_server_error",
            code: "internal_error",
          },
        },
        500,
      );
    }
  });

  return router;
}

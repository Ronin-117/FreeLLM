import { PROVIDER_CATALOG } from "@/providers/catalog";
import { NoHealthyRouteError, executeChatRoute, startStreamRoute } from "@/router/executor";
import { Hono } from "hono";
import { streamText } from "hono/streaming";
import { z } from "zod";
import { type AppEnv, requireProjectApiKey } from "./middleware";

const ContentPartSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("image_url"),
    image_url: z.object({
      url: z.string().min(1),
      detail: z.string().optional(),
    }),
  }),
]);

const ToolCallSchema = z.object({
  id: z.string().min(1),
  type: z.literal("function"),
  function: z.object({
    name: z.string().min(1),
    arguments: z.string(),
  }),
});

const MessageSchema = z
  .object({
    role: z.enum(["system", "developer", "user", "assistant", "tool"]),
    content: z.union([z.string(), z.array(ContentPartSchema), z.null()]).optional(),
    name: z.string().optional(),
    tool_call_id: z.string().optional(),
    tool_calls: z.array(ToolCallSchema).optional(),
  })
  .refine(
    (m) => {
      if (m.role === "assistant" && m.tool_calls && m.tool_calls.length > 0) return true;
      if (typeof m.content === "string") return m.content.length > 0;
      if (Array.isArray(m.content)) return m.content.length > 0;
      return false;
    },
    { message: "Message content cannot be empty unless assistant includes tool_calls" },
  );

const ToolDefinitionSchema = z.object({
  type: z.literal("function"),
  function: z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    parameters: z.record(z.unknown()).optional(),
  }),
});

const ChatCompletionSchema = z.object({
  model: z.string().min(1).default("auto"),
  messages: z.array(MessageSchema).min(1, "At least one message is required"),
  stream: z.boolean().optional().default(false),
  stream_options: z.object({ include_usage: z.boolean().optional() }).optional(),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.number().int().positive().optional(),
  max_completion_tokens: z.number().int().positive().optional(),
  top_p: z.number().min(0).max(1).optional(),
  stop: z.union([z.string(), z.array(z.string())]).optional(),
  seed: z.number().int().optional(),
  presence_penalty: z.number().min(-2).max(2).optional(),
  frequency_penalty: z.number().min(-2).max(2).optional(),
  tools: z.array(ToolDefinitionSchema).optional(),
  tool_choice: z
    .union([
      z.enum(["none", "auto", "required"]),
      z.object({
        type: z.literal("function"),
        function: z.object({ name: z.string().min(1) }),
      }),
    ])
    .optional(),
  response_format: z
    .object({
      type: z.enum(["text", "json_object", "json_schema"]),
      json_schema: z
        .object({
          name: z.string().optional(),
          description: z.string().optional(),
          strict: z.boolean().optional(),
          schema: z.record(z.unknown()).optional(),
        })
        .optional(),
    })
    .optional(),
});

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

    const db = c.get("db");
    const breaker = c.get("breaker");
    const logger = c.get("logger");
    const timeoutMs = c.get("config").requestTimeoutMs;

    if (!parsed.data.stream) {
      try {
        const result = await executeChatRoute({
          db,
          breaker,
          logger,
          timeoutMs,
          request: parsed.data,
          project,
        });

        c.header("X-Router-Provider", result.meta.providerId);
        c.header("X-Router-Model", result.meta.modelId);
        c.header("X-Router-Fallback-Depth", String(result.meta.fallbackDepth));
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
      const started = await startStreamRoute({
        db,
        breaker,
        logger,
        timeoutMs,
        request: parsed.data,
        project,
      });

      c.header("X-Router-Provider", started.candidate.providerId);
      c.header("X-Router-Model", started.candidate.modelId);
      c.header("X-Router-Fallback-Depth", String(started.fallbackDepth));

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
          breaker.recordSuccess(started.candidate.providerId, latencyMs);

          db.recordRequestLog({
            projectId: project.id,
            projectName: project.name,
            providerId: started.candidate.providerId,
            modelId: started.candidate.modelId,
            qualityTier: project.qualityTier,
            loadLevel: project.loadLevel,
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
          breaker.recordFailure(started.candidate.providerId, String(err));
          db.recordRequestLog({
            projectId: project.id,
            projectName: project.name,
            providerId: started.candidate.providerId,
            modelId: started.candidate.modelId,
            qualityTier: project.qualityTier,
            loadLevel: project.loadLevel,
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

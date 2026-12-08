import { NoHealthyRouteError, executeChatRoute, startStreamRoute } from "@/router/executor";
import { Hono } from "hono";
import { streamText } from "hono/streaming";
import { z } from "zod";
import { type AppEnv, requireUserSession } from "./middleware";

const PlaygroundSchema = z.object({
  projectId: z.string().optional(),
  qualityTier: z.enum(["high", "balanced", "fast"]).optional(),
  loadLevel: z.enum(["low", "medium", "high"]).optional(),
  model: z.string().optional().default("auto"),
  messages: z
    .array(
      z.object({
        role: z.enum(["system", "user", "assistant"]),
        content: z.string().min(1),
      }),
    )
    .min(1),
  stream: z.boolean().optional().default(true),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.number().int().positive().optional(),
});

export function createPlaygroundRoutes() {
  const router = new Hono<AppEnv>();
  router.use("*", requireUserSession);

  router.post("/chat", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = PlaygroundSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { message: parsed.error.issues[0]?.message ?? "Invalid playground request" } },
        400,
      );
    }

    const db = c.get("db");
    const breaker = c.get("breaker");
    const logger = c.get("logger");
    const config = c.get("config");

    const targetProject = parsed.data.projectId ? db.getProjectById(parsed.data.projectId) : null;
    if (parsed.data.projectId && !targetProject) {
      return c.json({ error: { message: "Selected project not found" } }, 404);
    }

    const policy = targetProject
      ? {
          id: targetProject.id,
          name: targetProject.name,
          loadLevel: parsed.data.loadLevel ?? targetProject.loadLevel,
          qualityTier: parsed.data.qualityTier ?? targetProject.qualityTier,
        }
      : {
          id: "playground",
          name: "Playground",
          loadLevel: parsed.data.loadLevel ?? "high",
          qualityTier: parsed.data.qualityTier ?? "balanced",
        };

    const reqPayload = {
      model: parsed.data.model,
      messages: parsed.data.messages,
      stream: parsed.data.stream,
      temperature: parsed.data.temperature,
      max_tokens: parsed.data.max_tokens,
    };

    if (!parsed.data.stream) {
      try {
        const result = await executeChatRoute({
          db,
          breaker,
          logger,
          timeoutMs: config.requestTimeoutMs,
          request: reqPayload,
          project: policy,
        });
        return c.json({ response: result.response, meta: result.meta });
      } catch (err) {
        if (err instanceof NoHealthyRouteError) {
          return c.json({ error: { message: err.message, attempts: err.attempts } }, 503);
        }
        return c.json({ error: { message: String(err) } }, 500);
      }
    }

    try {
      const started = await startStreamRoute({
        db,
        breaker,
        logger,
        timeoutMs: config.requestTimeoutMs,
        request: reqPayload,
        project: {
          id: targetProject ? targetProject.id : null,
          name: policy.name,
          loadLevel: policy.loadLevel,
          qualityTier: policy.qualityTier,
        },
      });

      c.header("X-Router-Provider", started.candidate.providerId);
      c.header("X-Router-Model", started.candidate.modelId);
      c.header("X-Router-Fallback-Depth", String(started.fallbackDepth));

      return streamText(c, async (stream) => {
        let chunkCount = 0;
        try {
          await stream.write(
            `data: ${JSON.stringify({
              router_meta: {
                providerId: started.candidate.providerId,
                providerName: started.candidate.providerName,
                modelId: started.candidate.modelId,
                fallbackDepth: started.fallbackDepth,
              },
            })}\n\n`,
          );

          await stream.write(`data: ${JSON.stringify(started.firstChunk)}\n\n`);
          chunkCount++;

          for await (const chunk of started.rest) {
            await stream.write(`data: ${JSON.stringify(chunk)}\n\n`);
            chunkCount++;
          }

          await stream.write("data: [DONE]\n\n");
          const latencyMs = Date.now() - started.startMs;
          breaker.recordSuccess(started.candidate.providerId, latencyMs, started.candidate.modelId);

          db.recordRequestLog({
            projectId: targetProject ? targetProject.id : null,
            projectName: policy.name,
            providerId: started.candidate.providerId,
            modelId: started.candidate.modelId,
            qualityTier: policy.qualityTier,
            loadLevel: policy.loadLevel,
            fallbackDepth: started.fallbackDepth,
            promptTokens: 0,
            completionTokens: chunkCount,
            totalTokens: chunkCount,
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
            projectId: targetProject ? targetProject.id : null,
            projectName: policy.name,
            providerId: started.candidate.providerId,
            modelId: started.candidate.modelId,
            qualityTier: policy.qualityTier,
            loadLevel: policy.loadLevel,
            fallbackDepth: started.fallbackDepth,
            promptTokens: 0,
            completionTokens: chunkCount,
            totalTokens: chunkCount,
            latencyMs,
            success: false,
            errorCode: "STREAM_INTERRUPTED",
            errorMessage: String(err),
            streaming: true,
          });
          await stream.write(`data: ${JSON.stringify({ error: { message: "Stream interrupted" } })}\n\n`);
        }
      });
    } catch (err) {
      if (err instanceof NoHealthyRouteError) {
        return c.json({ error: { message: err.message, attempts: err.attempts } }, 503);
      }
      return c.json({ error: { message: String(err) } }, 500);
    }
  });

  return router;
}

import { generateProjectApiKey } from "@/auth/service";
import type { LoadLevel, QualityTier } from "@/providers/catalog";
import { buildRoutingPlan } from "@/router/planner";
import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, requireUserSession } from "./middleware";

const LoadEnum = z.enum(["low", "medium", "high"]);
const QualityEnum = z.enum(["high", "balanced", "fast"]);

export function createProjectsRoutes() {
  const router = new Hono<AppEnv>();
  router.use("*", requireUserSession);

  router.get("/preview-chain", (c) => {
    const loadRaw = c.req.query("load") ?? "medium";
    const qualityRaw = c.req.query("quality") ?? "balanced";

    const loadParsed = LoadEnum.safeParse(loadRaw);
    const qualityParsed = QualityEnum.safeParse(qualityRaw);
    const loadLevel: LoadLevel = loadParsed.success ? loadParsed.data : "medium";
    const qualityTier: QualityTier = qualityParsed.success ? qualityParsed.data : "balanced";

    const plan = buildRoutingPlan({
      loadLevel,
      qualityTier,
      providers: c.get("db").listProviders(),
      breaker: c.get("breaker"),
      includeOpenCircuits: true,
    });

    return c.json({
      loadLevel,
      qualityTier,
      chain: plan.map((step, idx) => ({
        step: idx + 1,
        providerId: step.providerId,
        providerName: step.providerName,
        modelId: step.modelId,
        tier: step.tier,
      })),
    });
  });

  router.get("/", (c) => {
    const db = c.get("db");
    const breaker = c.get("breaker");
    const providers = db.listProviders();

    const projects = db.listProjects().map((proj) => {
      const chain = buildRoutingPlan({
        loadLevel: proj.loadLevel,
        qualityTier: proj.qualityTier,
        providers,
        breaker,
        includeOpenCircuits: true,
      });

      return {
        id: proj.id,
        name: proj.name,
        keyPrefix: proj.keyPrefix,
        loadLevel: proj.loadLevel,
        qualityTier: proj.qualityTier,
        enabled: proj.enabled,
        totalRequests: proj.totalRequests,
        totalTokens: proj.totalTokens,
        createdAt: proj.createdAt,
        updatedAt: proj.updatedAt,
        chainLength: chain.length,
        chainPreview: chain.map((s) => ({
          providerId: s.providerId,
          providerName: s.providerName,
          modelId: s.modelId,
        })),
      };
    });

    return c.json({ projects });
  });

  router.post("/", async (c) => {
    const body = await c.req.json().catch(() => null);
    const Schema = z.object({
      name: z.string().trim().min(1, "Project name is required").max(80),
      loadLevel: LoadEnum,
      qualityTier: QualityEnum,
    });

    const parsed = Schema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { message: parsed.error.issues[0]?.message ?? "Invalid project parameters" } },
        400,
      );
    }

    const { rawKey, keyHash, keyPrefix } = generateProjectApiKey();
    const project = c.get("db").createProject({
      name: parsed.data.name,
      apiKeyHash: keyHash,
      keyPrefix,
      loadLevel: parsed.data.loadLevel,
      qualityTier: parsed.data.qualityTier,
    });

    return c.json(
      {
        project: {
          id: project.id,
          name: project.name,
          keyPrefix: project.keyPrefix,
          loadLevel: project.loadLevel,
          qualityTier: project.qualityTier,
          enabled: project.enabled,
          totalRequests: project.totalRequests,
          totalTokens: project.totalTokens,
          createdAt: project.createdAt,
        },
        apiKey: rawKey,
      },
      201,
    );
  });

  router.patch("/:id", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => null);
    const Schema = z.object({
      name: z.string().trim().min(1).max(80).optional(),
      loadLevel: LoadEnum.optional(),
      qualityTier: QualityEnum.optional(),
      enabled: z.boolean().optional(),
    });

    const parsed = Schema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { message: "Invalid update payload" } }, 400);
    }

    const updated = c.get("db").updateProject(id, parsed.data);
    if (!updated) {
      return c.json({ error: { message: "Project not found" } }, 404);
    }

    return c.json({
      project: {
        id: updated.id,
        name: updated.name,
        keyPrefix: updated.keyPrefix,
        loadLevel: updated.loadLevel,
        qualityTier: updated.qualityTier,
        enabled: updated.enabled,
        totalRequests: updated.totalRequests,
        totalTokens: updated.totalTokens,
        updatedAt: updated.updatedAt,
      },
    });
  });

  router.post("/:id/rotate", (c) => {
    const id = c.req.param("id");
    const { rawKey, keyHash, keyPrefix } = generateProjectApiKey();
    const updated = c.get("db").updateProject(id, { apiKeyHash: keyHash, keyPrefix });
    if (!updated) {
      return c.json({ error: { message: "Project not found" } }, 404);
    }

    return c.json({
      project: {
        id: updated.id,
        name: updated.name,
        keyPrefix: updated.keyPrefix,
      },
      apiKey: rawKey,
    });
  });

  router.delete("/:id", (c) => {
    const id = c.req.param("id");
    const deleted = c.get("db").deleteProject(id);
    if (!deleted) {
      return c.json({ error: { message: "Project not found" } }, 404);
    }
    return c.json({ ok: true });
  });

  return router;
}

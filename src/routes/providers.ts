import { testProviderKey, validateOllamaUrl } from "@/providers/adapters";
import { PROVIDER_CATALOG, getProviderDefinition } from "@/providers/catalog";
import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, requireUserSession } from "./middleware";

function maskKey(key: string | null): string | null {
  if (!key) return null;
  if (key.length <= 8) return "••••••••";
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

export function createProvidersRoutes() {
  const router = new Hono<AppEnv>();
  router.use("*", requireUserSession);

  router.get("/", (c) => {
    const db = c.get("db");
    const breaker = c.get("breaker");
    const configs = new Map(db.listProviders().map((p) => [p.providerId, p]));

    const providers = PROVIDER_CATALOG.map((def) => {
      const cfg = configs.get(def.id);
      const health = breaker.getSnapshot(def.id);
      const configured = def.requiresKey
        ? Boolean(cfg?.apiKey && cfg.apiKey.length > 0)
        : Boolean(cfg?.baseUrl && cfg.baseUrl.length > 0);

      return {
        id: def.id,
        name: def.name,
        tagline: def.tagline,
        requiresCard: def.requiresCard,
        freeTierSummary: def.freeTierSummary,
        consoleUrl: def.consoleUrl,
        requiresKey: def.requiresKey,
        defaultBaseUrl: def.defaultBaseUrl,
        baseUrl: def.id === "ollama" ? (cfg?.baseUrl ?? def.defaultBaseUrl) : def.defaultBaseUrl,
        enabled: cfg?.enabled ?? true,
        configured,
        keyHint: maskKey(cfg?.apiKey ?? null),
        modelsByQuality: def.modelsByQuality,
        health,
        updatedAt: cfg?.updatedAt ?? null,
      };
    });

    return c.json({ providers });
  });

  router.put("/:id", async (c) => {
    const id = c.req.param("id");
    const def = getProviderDefinition(id);
    if (!def) {
      return c.json({ error: { message: "Unknown provider" } }, 404);
    }

    const body = await c.req.json().catch(() => null);
    const Schema = z.object({
      apiKey: z.string().trim().optional(),
      baseUrl: z.string().trim().optional(),
      enabled: z.boolean().optional(),
    });

    const parsed = Schema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { message: "Invalid provider configuration" } }, 400);
    }

    let sanitizedBaseUrl: string | undefined;
    if (def.id === "ollama" && parsed.data.baseUrl !== undefined && parsed.data.baseUrl !== "") {
      try {
        sanitizedBaseUrl = validateOllamaUrl(parsed.data.baseUrl);
      } catch (err) {
        return c.json(
          { error: { message: err instanceof Error ? err.message : "Invalid base URL" } },
          400,
        );
      }
    }

    const updated = c.get("db").updateProvider(def.id, {
      apiKey: parsed.data.apiKey !== undefined ? (parsed.data.apiKey || null) : undefined,
      baseUrl: sanitizedBaseUrl,
      enabled: parsed.data.enabled,
    });

    if (parsed.data.apiKey) {
      c.get("breaker").reset(def.id);
    }

    return c.json({
      provider: {
        id: def.id,
        enabled: updated?.enabled ?? true,
        configured: def.requiresKey ? Boolean(updated?.apiKey) : Boolean(updated?.baseUrl),
        keyHint: maskKey(updated?.apiKey ?? null),
      },
    });
  });

  router.delete("/:id/key", (c) => {
    const id = c.req.param("id");
    const def = getProviderDefinition(id);
    if (!def) return c.json({ error: { message: "Unknown provider" } }, 404);

    c.get("db").updateProvider(def.id, { apiKey: null });
    c.get("breaker").reset(def.id);
    return c.json({ ok: true });
  });

  router.post("/:id/test", async (c) => {
    const id = c.req.param("id");
    const def = getProviderDefinition(id);
    if (!def) return c.json({ error: { message: "Unknown provider" } }, 404);

    const body = (await c.req.json().catch(() => ({}))) as { apiKey?: string; baseUrl?: string };
    const stored = c.get("db").getProvider(def.id);

    const keyToTest = body.apiKey?.trim() || stored?.apiKey || "";
    if (def.requiresKey && !keyToTest) {
      return c.json({ ok: false, error: "No API key configured for this provider" }, 400);
    }

    let urlToTest = def.defaultBaseUrl;
    if (def.id === "ollama") {
      const candidateUrl = body.baseUrl?.trim() || stored?.baseUrl || def.defaultBaseUrl;
      try {
        urlToTest = validateOllamaUrl(candidateUrl);
      } catch (err) {
        return c.json(
          { ok: false, error: err instanceof Error ? err.message : "Invalid Ollama URL" },
          400,
        );
      }
    }

    const result = await testProviderKey({
      protocol: def.protocol,
      baseUrl: urlToTest,
      apiKey: keyToTest,
      providerId: def.id,
    });

    if (result.ok) {
      c.get("breaker").reset(def.id);
    }

    return c.json(result);
  });

  router.post("/:id/reset-breaker", (c) => {
    const id = c.req.param("id");
    if (!getProviderDefinition(id)) {
      return c.json({ error: { message: "Unknown provider" } }, 404);
    }
    c.get("breaker").reset(id);
    return c.json({ ok: true });
  });

  return router;
}

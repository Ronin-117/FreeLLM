/**
 * src/gateway/routes/models.ts
 *
 * GET /v1/models — list all available models across all providers.
 *
 * Returns an OpenAI-compatible models list response. Clients use this
 * to discover what models are available without reading documentation.
 *
 * Tools like Open WebUI and Continue.dev call this on startup to
 * populate their model selector dropdown automatically.
 */

import type { ModelsListResponse } from "@/types";
import { Hono } from "hono";
import type { AppEnv } from "../types";

type ModelEntry = { id: string; providerId: string };

export function createModelsRoutes(getAvailableModels: () => ModelEntry[]) {
  const router = new Hono<AppEnv>();

  router.get("/", (c) => {
    const models = getAvailableModels();
    const now = Math.floor(Date.now() / 1000);

    const response: ModelsListResponse = {
      object: "list",
      data: models.map((m) => ({
        id: m.id,
        object: "model",
        created: now,
        owned_by: m.providerId,
      })),
    };

    return c.json(response);
  });

  return router;
}

/**
 * src/admin/routes/providers.ts
 *
 * Admin API — provider and credential management endpoints.
 * Every handler wrapped in try/catch for clean JSON error responses.
 */

import type { DbClient } from "@/db/client";
import { credentials, providers } from "@/db/schema";
import type { AppEnv } from "@/gateway/types";
import type { CredentialPoolManager } from "@/pool/manager";
import type { CredentialKeys } from "@/types";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

export function createProviderRoutes(db: DbClient, pool: CredentialPoolManager) {
  const router = new Hono<AppEnv>();

  // ── GET /admin/api/providers ─────────────────────────────────────────────
  router.get("/", async (c) => {
    try {
      const [allProviders, allCredentials] = await Promise.all([
        db.select().from(providers),
        db.select().from(credentials),
      ]);

      const result = allProviders.map((p) => {
        const providerCreds = allCredentials.filter((cr) => cr.providerId === p.id);
        const enabledCreds = providerCreds.filter((cr) => cr.enabled);
        return {
          ...p,
          credentialCount: providerCreds.length,
          enabledCredentialCount: enabledCreds.length,
          hasHealthyCredentials: pool.getCredentials(p.id).some((cr) => {
            const state = pool.getBreakerStatus(cr.id);
            return cr.enabled && state?.status !== "open";
          }),
        };
      });

      return c.json({ providers: result });
    } catch (err) {
      c.get("logger").error({ error: String(err) }, "Failed to list providers");
      return c.json({ error: { message: "Failed to list providers" } }, 500);
    }
  });

  // ── GET /admin/api/providers/:id ─────────────────────────────────────────
  router.get("/:id", async (c) => {
    try {
      const id = c.req.param("id");
      const rows = await db.select().from(providers).where(eq(providers.id, id));
      if (!rows[0]) return c.json({ error: { message: "Provider not found" } }, 404);
      return c.json({ provider: rows[0] });
    } catch (err) {
      c.get("logger").error({ error: String(err) }, "Failed to get provider");
      return c.json({ error: { message: "Failed to get provider" } }, 500);
    }
  });

  // ── PATCH /admin/api/providers/:id ───────────────────────────────────────
  router.patch("/:id", async (c) => {
    try {
      const id = c.req.param("id");
      const body = (await c.req.json()) as Record<string, unknown>;

      const UpdateSchema = z.object({
        enabled: z.boolean().optional(),
        strategy: z.string().optional().nullable(),
        timeoutMs: z.number().int().positive().optional(),
        maxRetries: z.number().int().min(0).max(10).optional(),
        baseUrl: z.string().url().optional().nullable(),
      });

      const parsed = UpdateSchema.safeParse(body);
      if (!parsed.success) {
        return c.json({ error: { message: "Invalid request body" } }, 400);
      }

      await db
        .update(providers)
        .set({ ...parsed.data, updatedAt: new Date().toISOString() })
        .where(eq(providers.id, id));

      const updated = await db.select().from(providers).where(eq(providers.id, id));
      return c.json({ provider: updated[0] });
    } catch (err) {
      c.get("logger").error({ error: String(err) }, "Failed to update provider");
      return c.json({ error: { message: "Failed to update provider" } }, 500);
    }
  });

  // ── GET /admin/api/providers/:id/credentials ─────────────────────────────
  router.get("/:id/credentials", async (c) => {
    try {
      const providerId = c.req.param("id");
      const creds = await db
        .select()
        .from(credentials)
        .where(eq(credentials.providerId, providerId));

      const enriched = creds.map((cred) => {
        const stats = pool.getStats(cred.id);
        const breakerState = pool.getBreakerStatus(cred.id);
        return {
          id: cred.id,
          label: cred.label,
          enabled: Boolean(cred.enabled),
          createdAt: cred.createdAt,
          circuitStatus: breakerState?.status ?? cred.circuitStatus,
          activeRequests: stats?.activeRequests ?? 0,
          totalRequests: stats?.totalRequests ?? 0,
          totalErrors: stats?.totalErrors ?? 0,
          avgLatencyMs: Math.round(stats?.avgLatencyMs ?? 0),
          tokensThisWindow: stats?.tokensThisWindow ?? 0,
          lastSuccessAt: stats?.lastSuccessAt?.toISOString() ?? null,
          lastFailureAt: stats?.lastFailureAt?.toISOString() ?? null,
        };
      });

      return c.json({ credentials: enriched });
    } catch (err) {
      c.get("logger").error({ error: String(err) }, "Failed to list credentials");
      return c.json({ error: { message: "Failed to list credentials" } }, 500);
    }
  });

  // ── POST /admin/api/providers/:id/credentials ────────────────────────────
  router.post("/:id/credentials", async (c) => {
    try {
      const providerId = c.req.param("id");
      const body = (await c.req.json()) as Record<string, unknown>;

      const AddSchema = z.object({
        label: z.string().min(1),
        apiKey: z.string().min(1).optional(),
        baseUrl: z.string().optional(),
      });

      const parsed = AddSchema.safeParse(body);
      if (!parsed.success) {
        return c.json(
          { error: { message: "label and apiKey (or baseUrl for Ollama) required" } },
          400,
        );
      }

      let keys: CredentialKeys;
      if (providerId === "ollama") {
        if (!parsed.data.baseUrl) {
          return c.json({ error: { message: "baseUrl is required for Ollama" } }, 400);
        }
        keys = { kind: "ollama", baseUrl: parsed.data.baseUrl, apiKey: parsed.data.apiKey };
      } else {
        if (!parsed.data.apiKey) {
          return c.json({ error: { message: "apiKey is required" } }, 400);
        }
        keys = {
          kind: providerId as "gemini" | "openrouter" | "grok",
          apiKey: parsed.data.apiKey,
        };
      }

      const id = crypto.randomUUID();

      await db.insert(credentials).values({
        id,
        providerId,
        label: parsed.data.label,
        keysJson: JSON.stringify(keys),
        enabled: true,
        circuitStatus: "closed",
      });

      await pool.addCredential({
        id,
        providerId,
        label: parsed.data.label,
        keys,
        circuitState: { status: "closed" },
        createdAt: new Date(),
        enabled: true,
      });

      c.get("logger").info(
        { credentialId: id, providerId, event: "credential_created" },
        "Credential added via admin API",
      );

      return c.json({ id, message: "Credential added successfully" }, 201);
    } catch (err) {
      c.get("logger").error({ error: String(err) }, "Failed to add credential");
      return c.json({ error: { message: "Failed to add credential" } }, 500);
    }
  });

  // ── PATCH /admin/api/providers/:id/credentials/:cid ─────────────────────
  router.patch("/:id/credentials/:cid", async (c) => {
    try {
      const credId = c.req.param("cid");
      const body = (await c.req.json()) as Record<string, unknown>;

      const UpdateSchema = z.object({
        label: z.string().min(1).optional(),
        enabled: z.boolean().optional(),
      });

      const parsed = UpdateSchema.safeParse(body);
      if (!parsed.success) {
        return c.json({ error: { message: "Invalid request body" } }, 400);
      }

      await db
        .update(credentials)
        .set({ ...parsed.data, updatedAt: new Date().toISOString() })
        .where(eq(credentials.id, credId));

      return c.json({ message: "Updated" });
    } catch (err) {
      c.get("logger").error({ error: String(err) }, "Failed to update credential");
      return c.json({ error: { message: "Failed to update credential" } }, 500);
    }
  });

  // ── DELETE /admin/api/providers/:id/credentials/:cid ────────────────────
  router.delete("/:id/credentials/:cid", async (c) => {
    try {
      const credId = c.req.param("cid");
      await db.delete(credentials).where(eq(credentials.id, credId));
      await pool.removeCredential(credId);
      return c.json({ message: "Credential removed" });
    } catch (err) {
      c.get("logger").error({ error: String(err) }, "Failed to remove credential");
      return c.json({ error: { message: "Failed to remove credential" } }, 500);
    }
  });

  // ── POST .../credentials/:cid/reset-breaker ──────────────────────────────
  router.post("/:id/credentials/:cid/reset-breaker", (c) => {
    const credId = c.req.param("cid");
    pool.resetBreaker(credId);
    return c.json({ message: "Circuit breaker reset" });
  });

  return router;
}

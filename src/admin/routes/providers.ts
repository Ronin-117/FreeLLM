/**
 * src/admin/routes/providers.ts
 *
 * Admin API — provider and credential management endpoints.
 *
 * These routes power the admin dashboard's provider management page.
 * All routes require admin authentication (handled by the admin middleware).
 *
 * REST design:
 * ─────────────
 *   GET    /admin/providers              → list all providers + credential counts
 *   GET    /admin/providers/:id          → single provider detail
 *   PATCH  /admin/providers/:id          → update provider settings
 *
 *   GET    /admin/providers/:id/credentials       → list credentials for provider
 *   POST   /admin/providers/:id/credentials       → add a new credential
 *   PATCH  /admin/providers/:id/credentials/:cid  → update credential label/enabled
 *   DELETE /admin/providers/:id/credentials/:cid  → remove credential
 *   POST   /admin/providers/:id/credentials/:cid/reset-breaker → manually reset circuit
 *
 * MNC practice: REST resource nesting for ownership relationships.
 * Credentials belong to providers: /providers/:id/credentials
 * This makes the ownership clear in the URL — no ambiguity about
 * which provider a credential belongs to.
 */

import { Hono } from "hono";
import { z } from "zod";
import { eq } from "drizzle-orm";
import type { DbClient } from "@/db/client";
import { providers, credentials } from "@/db/schema";
import type { CredentialPoolManager } from "@/pool/manager";
import type { AppEnv } from "@/gateway/types";
import type { CredentialKeys } from "@/types";

export function createProviderRoutes(db: DbClient, pool: CredentialPoolManager) {
  const router = new Hono<AppEnv>();

  // ── GET /admin/providers ────────────────────────────────────────────────
  router.get("/", async (c) => {
    const allProviders = await db.select().from(providers);
    const allCredentials = await db.select().from(credentials);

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
  });

  // ── GET /admin/providers/:id ────────────────────────────────────────────
  router.get("/:id", async (c) => {
    const id = c.req.param("id");
    const rows = await db.select().from(providers).where(eq(providers.id, id));
    if (!rows[0]) return c.json({ error: { message: "Provider not found" } }, 404);
    return c.json({ provider: rows[0] });
  });

  // ── PATCH /admin/providers/:id ──────────────────────────────────────────
  router.patch("/:id", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json() as Record<string, unknown>;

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
  });

  // ── GET /admin/providers/:id/credentials ───────────────────────────────
  router.get("/:id/credentials", async (c) => {
    const providerId = c.req.param("id");
    const creds = await db
      .select()
      .from(credentials)
      .where(eq(credentials.providerId, providerId));

    // Enrich with live runtime stats from pool
    const enriched = creds.map((cred) => {
      const stats = pool.getStats(cred.id);
      const breakerState = pool.getBreakerStatus(cred.id);
      return {
        id: cred.id,
        label: cred.label,
        enabled: cred.enabled,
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
  });

  // ── POST /admin/providers/:id/credentials ──────────────────────────────
  router.post("/:id/credentials", async (c) => {
    const providerId = c.req.param("id");
    const body = await c.req.json() as Record<string, unknown>;

    const AddSchema = z.object({
      label: z.string().min(1),
      apiKey: z.string().min(1).optional(),
      baseUrl: z.string().url().optional(),
    });

    const parsed = AddSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { message: "label and apiKey (or baseUrl for Ollama) required" } }, 400);
    }

    // Build CredentialKeys based on provider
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

    // Add to live pool immediately — no restart needed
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
  });

  // ── PATCH /admin/providers/:id/credentials/:cid ────────────────────────
  router.patch("/:id/credentials/:cid", async (c) => {
    const credId = c.req.param("cid");
    const body = await c.req.json() as Record<string, unknown>;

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
  });

  // ── DELETE /admin/providers/:id/credentials/:cid ───────────────────────
  router.delete("/:id/credentials/:cid", async (c) => {
    const credId = c.req.param("cid");

    await db.delete(credentials).where(eq(credentials.id, credId));
    await pool.removeCredential(credId);

    return c.json({ message: "Credential removed" });
  });

  // ── POST .../credentials/:cid/reset-breaker ────────────────────────────
  router.post("/:id/credentials/:cid/reset-breaker", (c) => {
    const credId = c.req.param("cid");
    pool.resetBreaker(credId);
    return c.json({ message: "Circuit breaker reset" });
  });

  return router;
}

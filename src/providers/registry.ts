/**
 * src/providers/registry.ts
 *
 * Provider registry with:
 *   1. Live model discovery — fetches current models from each provider's API
 *   2. Capability groups — clubs equivalent models across providers together
 *   3. Cross-provider fallback — if primary provider is down, tries alternatives
 *
 * How cross-provider fallback works:
 * ────────────────────────────────────
 * Each model alias maps to a "capability group" containing equivalent models
 * from multiple providers. Example — the "fast" group:
 *   Primary:  gemini/gemini-2.5-flash        (Google's fast free model)
 *   Fallback: openrouter/llama-4-maverick     (Meta's fast model via OpenRouter)
 *   Fallback: grok/grok-3-mini               (xAI's fast model)
 *
 * When the chat route calls resolveModelWithFallbacks("gpt-4o"), it gets
 * all three options ordered by preference. It tries them in order — if
 * Gemini's circuit breaker is open, it automatically tries OpenRouter next.
 *
 * Why this matters:
 * ─────────────────
 * Free tier rate limits are low. Gemini's free tier is 250 requests/day.
 * With cross-provider fallback, once you hit Gemini's limit, requests
 * automatically continue through OpenRouter or Grok — zero downtime.
 */

import type { Logger } from "@/observability/logger";
import type { CredentialPoolManager } from "@/pool/manager";
import type { ModelInfo, ProviderAdapter } from "@/types";

import { geminiAdapter } from "./gemini/adapter";
import { grokAdapter } from "./grok/adapter";
import { ollamaAdapter } from "./ollama/adapter";
import { openRouterAdapter } from "./openrouter/adapter";

// ── Capability groups ──────────────────────────────────────────────────────
// Each group contains equivalent models ordered by preference.
// The router tries them in order for automatic cross-provider failover.

interface ModelCandidate {
  providerId: string;
  modelId: string;
}

const CAPABILITY_GROUPS: Record<string, ModelCandidate[]> = {
  // Fast tier — low latency, high throughput
  fast: [
    { providerId: "gemini", modelId: "gemini-2.5-flash" },
    { providerId: "openrouter", modelId: "meta-llama/llama-4-maverick:free" },
    { providerId: "grok", modelId: "grok-3-mini" },
  ],
  // Smart tier — best quality, slower
  smart: [
    { providerId: "gemini", modelId: "gemini-2.5-pro" },
    { providerId: "openrouter", modelId: "deepseek/deepseek-r1:free" },
    { providerId: "grok", modelId: "grok-3" },
  ],
  // Mini tier — fastest, cheapest, basic tasks
  mini: [
    { providerId: "gemini", modelId: "gemini-2.5-flash-lite" },
    { providerId: "openrouter", modelId: "meta-llama/llama-4-scout:free" },
    { providerId: "grok", modelId: "grok-3-mini" },
  ],
  // Reasoning tier — chain-of-thought, math, code
  reasoning: [
    { providerId: "openrouter", modelId: "deepseek/deepseek-r1:free" },
    { providerId: "gemini", modelId: "gemini-2.5-pro" },
    { providerId: "grok", modelId: "grok-3" },
  ],
};

// ── Model aliases ──────────────────────────────────────────────────────────
// Maps every alias a client might use to a capability group.
// Single-provider aliases (direct) map to a group with one entry.

const ALIAS_TO_GROUP: Record<string, string> = {
  // OpenAI-compatible aliases → our capability groups
  "gpt-4o": "fast",
  "gpt-4o-mini": "mini",
  "gpt-4-turbo": "smart",
  "gpt-4": "smart",
  "gpt-3.5-turbo": "mini",
  o1: "reasoning",
  "o1-mini": "reasoning",

  // Our own tier aliases
  fast: "fast",
  smart: "smart",
  mini: "mini",
  reasoning: "reasoning",

  // Gemini direct aliases
  "gemini-2.5-pro": "smart",
  "gemini-2.5-flash": "fast",
  "gemini-2.5-flash-lite": "mini",

  // OpenRouter direct aliases (still works — single-provider group below)
  "llama-4-maverick": "fast",
  "llama-4-scout": "mini",
  "deepseek-r1": "reasoning",
  "mistral-small": "fast",

  // Grok direct aliases
  "grok-3": "smart",
  "grok-3-mini": "fast",
};

// ── Registry ───────────────────────────────────────────────────────────────

export class ProviderRegistry {
  private readonly adapters = new Map<string, ProviderAdapter>();

  // Populated on startup by discoverModels()
  // providerId → list of model IDs available from that provider
  private discoveredModels = new Map<string, ModelInfo[]>();
  private discoveryDone = false;

  constructor() {
    this.register(geminiAdapter);
    this.register(openRouterAdapter);
    this.register(grokAdapter);
    this.register(ollamaAdapter);
  }

  register(adapter: ProviderAdapter): void {
    this.adapters.set(adapter.providerId, adapter);
  }

  getAdapter(providerId: string): ProviderAdapter | undefined {
    return this.adapters.get(providerId);
  }

  // ── Model resolution ─────────────────────────────────────────────────────

  /**
   * Resolve an alias to the PRIMARY (first) provider+model.
   * Used by the models route and basic routing.
   */
  resolveModel(alias: string): ModelCandidate | undefined {
    return this.resolveModelWithFallbacks(alias)[0];
  }

  /**
   * Resolve an alias to an ORDERED LIST of provider+model options.
   * The chat route tries them in order — first healthy provider wins.
   *
   * Priority:
   *   1. Direct "providerId:modelId" syntax  (e.g. "ollama:llama3.2")
   *   2. Known alias → capability group
   *   3. Dynamic discovery match
   *   4. Pass-through to Gemini as-is (last resort)
   */
  resolveModelWithFallbacks(alias: string): ModelCandidate[] {
    // Direct "provider:model" syntax
    if (alias.includes(":") && !alias.endsWith(":free")) {
      const [providerId, ...rest] = alias.split(":");
      if (providerId && this.adapters.has(providerId)) {
        return [{ providerId, modelId: rest.join(":") }];
      }
    }

    // Known alias → capability group
    const groupName = ALIAS_TO_GROUP[alias];
    if (groupName) {
      const group = CAPABILITY_GROUPS[groupName];
      if (group) return group;
    }

    // Check if alias matches a discovered model ID on any provider
    for (const [providerId, models] of this.discoveredModels) {
      const match = models.find((m) => m.id === alias);
      if (match) return [{ providerId, modelId: match.id }];
    }

    // OpenRouter pass-through — model IDs with "/" are OpenRouter namespaced
    if (alias.includes("/")) {
      return [{ providerId: "openrouter", modelId: alias }];
    }

    // Last resort — try Gemini with the alias as-is
    return [{ providerId: "gemini", modelId: alias }];
  }

  /**
   * Returns all model aliases for GET /v1/models.
   * Includes both static aliases and dynamically discovered ones.
   */
  getAllModels(): Array<{ id: string; providerId: string; name?: string }> {
    const models: Array<{ id: string; providerId: string; name?: string }> = [];
    const seen = new Set<string>();

    // Static aliases first
    for (const [alias, groupName] of Object.entries(ALIAS_TO_GROUP)) {
      const group = CAPABILITY_GROUPS[groupName];
      const primaryProvider = group?.[0]?.providerId ?? "gemini";
      if (!seen.has(alias)) {
        models.push({ id: alias, providerId: primaryProvider });
        seen.add(alias);
      }
    }

    // Dynamically discovered models (by their native ID)
    for (const [providerId, providerModels] of this.discoveredModels) {
      for (const model of providerModels) {
        if (!seen.has(model.id)) {
          models.push({ id: model.id, providerId, name: model.name });
          seen.add(model.id);
        }
      }
    }

    return models;
  }

  /**
   * Returns discovered models grouped by provider — used by admin API.
   */
  getDiscoveredModels(): Map<string, ModelInfo[]> {
    return this.discoveredModels;
  }

  // ── Live model discovery ─────────────────────────────────────────────────

  /**
   * Fetch current model lists from each provider's API.
   * Called once on startup. Non-fatal — falls back to static lists.
   *
   * Why on startup rather than per-request:
   *   Provider APIs have rate limits. We don't want to hit /v1/models
   *   on every incoming request. Once per startup is enough.
   *   The pool already has credentials — we use the first one to probe.
   */
  async discoverModels(pool: CredentialPoolManager, logger: Logger): Promise<void> {
    if (this.discoveryDone) return;

    logger.info("Discovering available models from providers...");

    const providerIds = ["gemini", "openrouter", "grok", "ollama"];
    const results = await Promise.allSettled(
      providerIds.map((id) => this.discoverForProvider(id, pool, logger)),
    );

    let discovered = 0;
    for (const result of results) {
      if (result.status === "fulfilled") discovered += result.value;
    }

    logger.info({ totalModels: discovered }, "Model discovery complete");
    this.discoveryDone = true;
  }

  private async discoverForProvider(
    providerId: string,
    pool: CredentialPoolManager,
    logger: Logger,
  ): Promise<number> {
    const adapter = this.adapters.get(providerId);
    if (!adapter) return 0;

    const credentials = pool.getCredentials(providerId);
    if (credentials.length === 0) return 0;

    // Use the first available credential to probe
    const credential = credentials[0];
    if (!credential || !credential.enabled) return 0;

    try {
      const models = await adapter.listModels(credential);
      this.discoveredModels.set(providerId, models);
      logger.info({ providerId, count: models.length }, "Discovered models");
      return models.length;
    } catch (err) {
      logger.warn(
        { providerId, error: String(err) },
        "Model discovery failed for provider — using static list",
      );
      return 0;
    }
  }

  // ── Credential seeding ────────────────────────────────────────────────────

  async seedFromEnv(pool: CredentialPoolManager, logger: Logger): Promise<void> {
    const seeds: Array<{ envVar: string; providerId: string; kind: string }> = [
      { envVar: "GEMINI_API_KEYS", providerId: "gemini", kind: "gemini" },
      { envVar: "OPENROUTER_API_KEYS", providerId: "openrouter", kind: "openrouter" },
      { envVar: "GROK_API_KEYS", providerId: "grok", kind: "grok" },
    ];

    for (const { envVar, providerId, kind } of seeds) {
      const raw = process.env[envVar] ?? "";
      const keys = raw
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean);

      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (!key) continue;
        await pool.addCredential({
          id: `${providerId}-env-${i}`,
          providerId,
          label: `${providerId} key ${i + 1} (env)`,
          keys: { kind: kind as "gemini" | "openrouter" | "grok", apiKey: key },
          circuitState: { status: "closed" },
          createdAt: new Date(),
          enabled: true,
        });
      }

      if (keys.length > 0) {
        logger.info({ providerId, count: keys.length }, "Seeded credentials from environment");
      }
    }

    const ollamaUrl = process.env.OLLAMA_BASE_URL;
    if (ollamaUrl) {
      await pool.addCredential({
        id: "ollama-env-0",
        providerId: "ollama",
        label: "Ollama (env)",
        keys: { kind: "ollama", baseUrl: ollamaUrl },
        circuitState: { status: "closed" },
        createdAt: new Date(),
        enabled: true,
      });
      logger.info({ baseUrl: ollamaUrl }, "Seeded Ollama credential from environment");
    }
  }
}

export const providerRegistry = new ProviderRegistry();

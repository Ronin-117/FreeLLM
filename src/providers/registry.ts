/**
 * src/providers/registry.ts
 *
 * Provider registry — the single place that knows about all adapters.
 *
 * The registry:
 *   1. Holds all registered ProviderAdapter instances
 *   2. Manages the model alias table
 *   3. Seeds the pool manager with credentials from env vars on startup
 *
 * Why a registry instead of direct imports?
 * ──────────────────────────────────────────
 * Without a registry, every part of the system that needs an adapter
 * would import it directly. When you add a new provider, you'd have
 * to find and update every import site.
 *
 * With a registry, you register once here. Everything else calls
 * registry.getAdapter("gemini") — zero changes needed elsewhere.
 *
 * This is the Service Locator pattern — useful for plugin architectures
 * where the set of implementations isn't known at compile time.
 *
 * MNC practice: Centralise discovery, decentralise implementation.
 * Each adapter file knows how to talk to its provider.
 * This registry knows which adapters exist.
 * The route handler knows neither — it just asks the registry.
 */

import type { ProviderAdapter } from "@/types";
import type { CredentialPoolManager } from "@/pool/manager";
import type { Config } from "@/config/loader";
import type { Logger } from "@/observability/logger";

import { geminiAdapter } from "./gemini/adapter";
import { openRouterAdapter } from "./openrouter/adapter";
import { grokAdapter } from "./grok/adapter";
import { ollamaAdapter } from "./ollama/adapter";

// ── Model alias table ──────────────────────────────────────────────────────
// Maps friendly names (that OpenAI-compatible clients send) to actual
// provider + model pairs. This is what lets clients use "gpt-4o"
// and get routed to Gemini transparently.

const MODEL_ALIASES: Record<string, { providerId: string; modelId: string }> = {
  // Gemini models (direct)
  "gemini-2.0-flash":         { providerId: "gemini", modelId: "gemini-2.0-flash-exp" },
  "gemini-2.0-flash-exp":     { providerId: "gemini", modelId: "gemini-2.0-flash-exp" },
  "gemini-1.5-flash":         { providerId: "gemini", modelId: "gemini-1.5-flash" },
  "gemini-1.5-flash-8b":      { providerId: "gemini", modelId: "gemini-1.5-flash-8b" },
  "gemini-1.5-pro":           { providerId: "gemini", modelId: "gemini-1.5-pro" },

  // OpenAI aliases → Gemini equivalents
  "gpt-4o":                   { providerId: "gemini", modelId: "gemini-2.0-flash-exp" },
  "gpt-4o-mini":              { providerId: "gemini", modelId: "gemini-1.5-flash" },
  "gpt-4-turbo":              { providerId: "gemini", modelId: "gemini-1.5-pro" },
  "gpt-3.5-turbo":            { providerId: "gemini", modelId: "gemini-1.5-flash" },

  // OpenRouter free models (direct)
  "llama-3.1-8b":             { providerId: "openrouter", modelId: "meta-llama/llama-3.1-8b-instruct:free" },
  "llama-3.2-3b":             { providerId: "openrouter", modelId: "meta-llama/llama-3.2-3b-instruct:free" },
  "mistral-7b":               { providerId: "openrouter", modelId: "mistralai/mistral-7b-instruct:free" },
  "gemma-2-9b":               { providerId: "openrouter", modelId: "google/gemma-2-9b-it:free" },

  // Grok
  "grok-beta":                { providerId: "grok", modelId: "grok-beta" },
  "grok-2":                   { providerId: "grok", modelId: "grok-2" },
};

// ── Registry class ─────────────────────────────────────────────────────────

export class ProviderRegistry {
  private readonly adapters = new Map<string, ProviderAdapter>();

  constructor() {
    // Register all adapters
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

  resolveModel(alias: string): { providerId: string; modelId: string } | undefined {
    // Direct alias lookup first
    const direct = MODEL_ALIASES[alias];
    if (direct) return direct;

    // If no alias, check if it's a direct provider:model format
    // e.g. "ollama:llama3.2" → { providerId: "ollama", modelId: "llama3.2" }
    if (alias.includes(":") && !alias.endsWith(":free")) {
      const [providerId, ...rest] = alias.split(":");
      if (providerId && this.adapters.has(providerId)) {
        return { providerId, modelId: rest.join(":") };
      }
    }

    return undefined;
  }

  getAllModels(): Array<{ id: string; providerId: string }> {
    return Object.entries(MODEL_ALIASES).map(([alias, { providerId }]) => ({
      id: alias,
      providerId,
    }));
  }

  /**
   * Seed the pool manager with credentials from environment variables.
   * Called once on startup before the server starts accepting requests.
   *
   * Env var format:
   *   GEMINI_API_KEYS=key1,key2,key3      (comma-separated)
   *   OPENROUTER_API_KEYS=key1,key2
   *   GROK_API_KEYS=key1
   *   OLLAMA_BASE_URL=http://localhost:11434
   */
  async seedFromEnv(pool: CredentialPoolManager, logger: Logger): Promise<void> {
    const seeds: Array<{ envVar: string; providerId: string; kind: string }> = [
      { envVar: "GEMINI_API_KEYS",      providerId: "gemini",      kind: "gemini" },
      { envVar: "OPENROUTER_API_KEYS",  providerId: "openrouter",  kind: "openrouter" },
      { envVar: "GROK_API_KEYS",        providerId: "grok",        kind: "grok" },
    ];

    for (const { envVar, providerId, kind } of seeds) {
      const raw = process.env[envVar] ?? "";
      const keys = raw.split(",").map((k) => k.trim()).filter(Boolean);

      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (!key) continue;

        await pool.addCredential({
          id: `${providerId}-env-${i}`,
          providerId,
          label: `${providerId} key ${i + 1} (from env)`,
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

    // Ollama is configured with a base URL, not API keys
    const ollamaUrl = process.env["OLLAMA_BASE_URL"];
    if (ollamaUrl) {
      await pool.addCredential({
        id: "ollama-env-0",
        providerId: "ollama",
        label: "Ollama (from env)",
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

/**
 * src/types/config.ts
 *
 * Runtime configuration types — the shape of gateway.yaml / admin UI config.
 *
 * We have two layers of config:
 *
 *   1. Process config (src/config/loader.ts)
 *      — Loaded from environment variables at startup
 *      — Things like PORT, LOG_LEVEL, GATEWAY_API_KEY
 *      — Immutable while the process is running
 *      — Changing requires a restart
 *
 *   2. Gateway config (this file)
 *      — Stored in the database, managed via the admin UI
 *      — Things like provider settings, model aliases, routing rules
 *      — MUTABLE — can be changed live without restarting
 *      — This is the config users actually interact with
 *
 * MNC practice: Separating operational config (env vars) from
 * application config (database) is standard at every company.
 * Env vars for secrets and infrastructure; DB for business logic config.
 */

// ── Gateway-level config ───────────────────────────────────────────────────

/**
 * The full runtime config of the gateway.
 * Loaded from DB on startup, updated live via admin API.
 */
export interface GatewayConfig {
  /** All configured providers with their credential pools */
  providers: ProviderConfig[];

  /** Model alias mappings — maps friendly names to provider+model pairs */
  aliases: ModelAlias[];

  /** Routing rules — which strategy to use for which models */
  routing: RoutingConfig;
}

// ── Provider config ────────────────────────────────────────────────────────

export interface ProviderConfig {
  /** Matches the adapter's providerId */
  id: string;

  /** Human-readable label shown in the admin UI */
  name: string;

  /** Whether this provider is enabled */
  enabled: boolean;

  /**
   * Routing strategy for this provider specifically.
   * If undefined, falls back to the global default strategy.
   */
  strategy?: RoutingStrategyName;

  /** Provider-specific settings (timeouts, base URLs, etc.) */
  settings: ProviderSettings;
}

export interface ProviderSettings {
  /** Request timeout in milliseconds. Default: 30000 (30s) */
  timeoutMs?: number;

  /** Maximum retries on transient errors. Default: 2 */
  maxRetries?: number;

  /** Custom base URL — for self-hosted or proxied providers */
  baseUrl?: string;
}

// ── Model aliases ──────────────────────────────────────────────────────────

/**
 * Model aliases let users request "gpt-4o" and get routed to the
 * best available free-tier equivalent automatically.
 *
 * Examples:
 *   "gpt-4o"          → gemini-2.0-flash-exp  (via Gemini)
 *   "gpt-3.5-turbo"   → gemini-1.5-flash      (via Gemini)
 *   "claude-3-haiku"  → meta-llama/llama-3.1  (via OpenRouter)
 *
 * This means tools configured for OpenAI work immediately with
 * zero configuration changes — just point them at the gateway.
 */
export interface ModelAlias {
  /** The alias the client requests (e.g. "gpt-4o") */
  alias: string;

  /** The actual provider to use */
  providerId: string;

  /** The actual model ID on that provider */
  modelId: string;

  /** Priority when multiple aliases match (lower = higher priority) */
  priority: number;
}

// ── Routing config ─────────────────────────────────────────────────────────

export interface RoutingConfig {
  /** Default strategy applied to all providers unless overridden */
  defaultStrategy: RoutingStrategyName;

  /** Per-model routing overrides */
  modelOverrides?: ModelRoutingOverride[];
}

export interface ModelRoutingOverride {
  /** Glob pattern matching model IDs (e.g. "gemini-*", "gpt-*") */
  pattern: string;

  /** Strategy to use for matching models */
  strategy: RoutingStrategyName;
}

export type RoutingStrategyName =
  | "round-robin"   // rotate through credentials evenly
  | "least-load"    // pick credential with fewest active requests
  | "cost-aware"    // prefer credentials with most remaining quota
  | "lowest-latency"; // pick fastest credential based on recent history

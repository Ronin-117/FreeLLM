/**
 * src/db/schema.ts
 *
 * Drizzle ORM schema — the single source of truth for the database.
 *
 * MNC practice: Schema as code, not as SQL files you manually maintain.
 * ───────────────────────────────────────────────────────────────────────
 * With Drizzle, the TypeScript schema IS the database schema.
 * You never ALTER TABLE manually. You change this file and run:
 *   bun run db:generate  → creates a new SQL migration file
 *   bun run db:migrate   → applies pending migrations
 *
 * This gives you:
 *   - Full audit trail of every schema change (migration files in git)
 *   - Type-safe queries — Drizzle infers TypeScript types from the schema
 *   - Rollback capability — migration files can be reverted
 *   - Reproducible setup — new developer runs migrations, gets exact schema
 *
 * Why SQLite:
 * ───────────────────────────────────────────────────────────────────────
 * This gateway is self-hosted. SQLite is embedded in the process —
 * no separate database server to install, configure, or maintain.
 * It handles our write volume (thousands of usage events/hour) easily.
 * Drizzle's dialect abstraction means swapping to PostgreSQL later
 * is a one-line change in db/client.ts.
 *
 * Table overview:
 *   providers      — registered provider configs (gemini, openrouter, etc.)
 *   credentials    — API keys per provider (multiple per provider = pooling)
 *   usage_events   — append-only log of every request (event sourcing)
 *   quota_windows  — aggregated quota usage per credential per time window
 *   model_aliases  — mapping of friendly names to provider+model pairs
 */

import { sqliteTable, text, integer, real } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

// ── providers ──────────────────────────────────────────────────────────────

/**
 * Registered provider configurations.
 * One row per provider (gemini, openrouter, grok, ollama).
 * Settings like timeout and base URL override the adapter defaults.
 */
export const providers = sqliteTable("providers", {
  id: text("id").primaryKey(),                        // "gemini", "openrouter", etc.
  name: text("name").notNull(),                       // "Google Gemini"
  enabled: integer("enabled", { mode: "boolean" })
    .notNull()
    .default(true),
  strategy: text("strategy"),                         // override default routing strategy
  timeoutMs: integer("timeout_ms").default(30_000),
  maxRetries: integer("max_retries").default(2),
  baseUrl: text("base_url"),                          // override for self-hosted providers
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
  updatedAt: text("updated_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

// ── credentials ────────────────────────────────────────────────────────────

/**
 * API credentials for each provider.
 * Multiple rows per provider = multi-account pooling.
 *
 * Security note: API keys are stored as plaintext here.
 * For production deployments handling sensitive keys, consider:
 *   - Encrypting the keys_json column at rest (AES-256)
 *   - Using environment variables instead of DB storage
 *   - Integrating with a secrets manager (Vault, AWS Secrets Manager)
 * For self-hosted personal use, plaintext SQLite is acceptable.
 */
export const credentials = sqliteTable("credentials", {
  id: text("id").primaryKey(),                        // UUID
  providerId: text("provider_id")
    .notNull()
    .references(() => providers.id, { onDelete: "cascade" }),
  label: text("label").notNull(),                     // "Personal Gemini key 1"
  keysJson: text("keys_json").notNull(),              // JSON of CredentialKeys
  enabled: integer("enabled", { mode: "boolean" })
    .notNull()
    .default(true),
  circuitStatus: text("circuit_status")
    .notNull()
    .default("closed"),                               // "closed" | "open" | "half-open"
  circuitOpenedAt: text("circuit_opened_at"),
  circuitResetAt: text("circuit_reset_at"),
  circuitReason: text("circuit_reason"),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
  updatedAt: text("updated_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

// ── usage_events ───────────────────────────────────────────────────────────

/**
 * Append-only log of every request served by the gateway.
 *
 * MNC practice: Event sourcing for usage tracking.
 * ──────────────────────────────────────────────────────
 * We never UPDATE usage data — we only INSERT events.
 * This gives us:
 *   - Full audit trail (who used what, when)
 *   - Time-travel queries ("what was usage on day X?")
 *   - Accurate aggregations ("total tokens this month")
 *   - No lost data from update races in concurrent scenarios
 *
 * The quota_windows table is a DERIVED view of this table —
 * it stores aggregated summaries for fast dashboard queries.
 * If quota_windows ever gets corrupted, you can rebuild it from
 * usage_events. The events are the source of truth.
 *
 * This is the same pattern used by:
 *   - Stripe (every charge event is immutable)
 *   - AWS CloudTrail (append-only audit log)
 *   - Every serious billing system
 */
export const usageEvents = sqliteTable("usage_events", {
  id: integer("id", { mode: "number" }).primaryKey({ autoIncrement: true }),
  credentialId: text("credential_id")
    .notNull()
    .references(() => credentials.id),
  providerId: text("provider_id").notNull(),
  modelId: text("model_id").notNull(),
  requestId: text("request_id"),                      // correlates with gateway logs
  promptTokens: integer("prompt_tokens").notNull().default(0),
  completionTokens: integer("completion_tokens").notNull().default(0),
  totalTokens: integer("total_tokens").notNull().default(0),
  latencyMs: integer("latency_ms").notNull(),
  success: integer("success", { mode: "boolean" }).notNull(),
  errorCode: text("error_code"),                      // ProviderErrorCode if failed
  streaming: integer("streaming", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

// ── quota_windows ──────────────────────────────────────────────────────────

/**
 * Aggregated quota usage per credential per time window.
 * Pre-computed summaries of usage_events for fast dashboard queries.
 *
 * windowKey format: "YYYY-MM" for monthly, "YYYY-MM-DD" for daily
 * e.g. "2025-01" means January 2025
 *
 * Updated by the quota ledger service after each request.
 * Used by the routing engine's cost-aware strategy and the admin UI.
 */
export const quotaWindows = sqliteTable("quota_windows", {
  id: integer("id", { mode: "number" }).primaryKey({ autoIncrement: true }),
  credentialId: text("credential_id")
    .notNull()
    .references(() => credentials.id),
  windowKey: text("window_key").notNull(),            // "2025-01"
  windowType: text("window_type").notNull(),          // "monthly" | "daily"
  totalRequests: integer("total_requests").notNull().default(0),
  successRequests: integer("success_requests").notNull().default(0),
  totalTokens: integer("total_tokens").notNull().default(0),
  totalLatencyMs: integer("total_latency_ms").notNull().default(0),
  updatedAt: text("updated_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

// ── model_aliases ──────────────────────────────────────────────────────────

/**
 * Model alias mappings stored in the database.
 * These supplement (and can override) the hard-coded aliases in registry.ts.
 * Users can add custom aliases via the admin UI.
 *
 * e.g. alias "my-fast-model" → provider "gemini", model "gemini-1.5-flash"
 */
export const modelAliases = sqliteTable("model_aliases", {
  id: integer("id", { mode: "number" }).primaryKey({ autoIncrement: true }),
  alias: text("alias").notNull().unique(),
  providerId: text("provider_id").notNull(),
  modelId: text("model_id").notNull(),
  priority: integer("priority").notNull().default(0),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

// ── Inferred TypeScript types ──────────────────────────────────────────────
// Drizzle generates these from the schema — no manual type definitions needed.

export type Provider = typeof providers.$inferSelect;
export type NewProvider = typeof providers.$inferInsert;

export type Credential = typeof credentials.$inferSelect;
export type NewCredential = typeof credentials.$inferInsert;

export type UsageEvent = typeof usageEvents.$inferSelect;
export type NewUsageEvent = typeof usageEvents.$inferInsert;

export type QuotaWindow = typeof quotaWindows.$inferSelect;
export type NewQuotaWindow = typeof quotaWindows.$inferInsert;

export type ModelAlias = typeof modelAliases.$inferSelect;
export type NewModelAlias = typeof modelAliases.$inferInsert;

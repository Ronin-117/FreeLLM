-- src/db/migrations/0001_initial_schema.sql
--
-- Initial schema migration.
-- Generated from src/db/schema.ts
-- Apply with: bun run db:migrate
--
-- MNC practice: Migration files are immutable once committed.
-- Never edit this file. To change the schema, edit schema.ts
-- and run `bun run db:generate` to create a new migration file.

-- ── providers ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `providers` (
  `id`          TEXT NOT NULL PRIMARY KEY,
  `name`        TEXT NOT NULL,
  `enabled`     INTEGER NOT NULL DEFAULT 1,
  `strategy`    TEXT,
  `timeout_ms`  INTEGER DEFAULT 30000,
  `max_retries` INTEGER DEFAULT 2,
  `base_url`    TEXT,
  `created_at`  TEXT NOT NULL DEFAULT (datetime('now')),
  `updated_at`  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Seed the four default providers
INSERT OR IGNORE INTO `providers` (`id`, `name`) VALUES
  ('gemini',      'Google Gemini'),
  ('openrouter',  'OpenRouter'),
  ('grok',        'Grok (xAI)'),
  ('ollama',      'Ollama (Local)');

-- ── credentials ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `credentials` (
  `id`                TEXT NOT NULL PRIMARY KEY,
  `provider_id`       TEXT NOT NULL REFERENCES `providers`(`id`) ON DELETE CASCADE,
  `label`             TEXT NOT NULL,
  `keys_json`         TEXT NOT NULL,
  `enabled`           INTEGER NOT NULL DEFAULT 1,
  `circuit_status`    TEXT NOT NULL DEFAULT 'closed',
  `circuit_opened_at` TEXT,
  `circuit_reset_at`  TEXT,
  `circuit_reason`    TEXT,
  `created_at`        TEXT NOT NULL DEFAULT (datetime('now')),
  `updated_at`        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS `credentials_provider_id_idx`
  ON `credentials`(`provider_id`);

CREATE INDEX IF NOT EXISTS `credentials_enabled_idx`
  ON `credentials`(`enabled`);

-- ── usage_events ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `usage_events` (
  `id`                INTEGER PRIMARY KEY AUTOINCREMENT,
  `credential_id`     TEXT NOT NULL REFERENCES `credentials`(`id`),
  `provider_id`       TEXT NOT NULL,
  `model_id`          TEXT NOT NULL,
  `request_id`        TEXT,
  `prompt_tokens`     INTEGER NOT NULL DEFAULT 0,
  `completion_tokens` INTEGER NOT NULL DEFAULT 0,
  `total_tokens`      INTEGER NOT NULL DEFAULT 0,
  `latency_ms`        INTEGER NOT NULL,
  `success`           INTEGER NOT NULL,
  `error_code`        TEXT,
  `streaming`         INTEGER NOT NULL DEFAULT 0,
  `created_at`        TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Indexes for common query patterns in the admin dashboard
CREATE INDEX IF NOT EXISTS `usage_events_credential_id_idx`
  ON `usage_events`(`credential_id`);

CREATE INDEX IF NOT EXISTS `usage_events_created_at_idx`
  ON `usage_events`(`created_at`);

CREATE INDEX IF NOT EXISTS `usage_events_provider_id_idx`
  ON `usage_events`(`provider_id`);

-- ── quota_windows ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `quota_windows` (
  `id`               INTEGER PRIMARY KEY AUTOINCREMENT,
  `credential_id`    TEXT NOT NULL REFERENCES `credentials`(`id`),
  `window_key`       TEXT NOT NULL,
  `window_type`      TEXT NOT NULL,
  `total_requests`   INTEGER NOT NULL DEFAULT 0,
  `success_requests` INTEGER NOT NULL DEFAULT 0,
  `total_tokens`     INTEGER NOT NULL DEFAULT 0,
  `total_latency_ms` INTEGER NOT NULL DEFAULT 0,
  `updated_at`       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS `quota_windows_credential_window_idx`
  ON `quota_windows`(`credential_id`, `window_key`, `window_type`);

-- ── model_aliases ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `model_aliases` (
  `id`          INTEGER PRIMARY KEY AUTOINCREMENT,
  `alias`       TEXT NOT NULL UNIQUE,
  `provider_id` TEXT NOT NULL,
  `model_id`    TEXT NOT NULL,
  `priority`    INTEGER NOT NULL DEFAULT 0,
  `enabled`     INTEGER NOT NULL DEFAULT 1,
  `created_at`  TEXT NOT NULL DEFAULT (datetime('now'))
);

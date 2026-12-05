import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PROVIDER_CATALOG, type LoadLevel, type ProviderId, type QualityTier } from "@/providers/catalog";

export interface UserRecord {
  id: string;
  username: string;
  passwordHash: string;
  createdAt: string;
}

export interface ProviderConfigRecord {
  providerId: ProviderId;
  name: string;
  apiKey: string | null;
  baseUrl: string | null;
  enabled: boolean;
  updatedAt: string;
}

export interface ProjectRecord {
  id: string;
  name: string;
  apiKeyHash: string;
  keyPrefix: string;
  loadLevel: LoadLevel;
  qualityTier: QualityTier;
  enabled: boolean;
  totalRequests: number;
  totalTokens: number;
  createdAt: string;
  updatedAt: string;
}

export interface RequestLogRecord {
  id: number;
  projectId: string | null;
  projectName: string | null;
  providerId: string;
  modelId: string;
  qualityTier: QualityTier;
  loadLevel: LoadLevel;
  fallbackDepth: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  success: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  streaming: boolean;
  createdAt: string;
}

export interface UsageSummary {
  totalRequests: number;
  successRequests: number;
  fallbackSaves: number;
  totalTokens: number;
  avgLatencyMs: number;
  activeProviders: number;
  activeProjects: number;
  byProvider: Array<{
    providerId: string;
    requests: number;
    successRequests: number;
    tokens: number;
    avgLatencyMs: number;
  }>;
}

const ENV_PROVIDER_KEYS: Array<{ id: ProviderId; envKey: string; isUrl?: boolean }> = [
  { id: "gemini", envKey: "GEMINI_API_KEY" },
  { id: "groq", envKey: "GROQ_API_KEY" },
  { id: "openrouter", envKey: "OPENROUTER_API_KEY" },
  { id: "nvidia", envKey: "NVIDIA_API_KEY" },
  { id: "cohere", envKey: "COHERE_API_KEY" },
  { id: "mistral", envKey: "MISTRAL_API_KEY" },
  { id: "ollama", envKey: "OLLAMA_BASE_URL", isUrl: true },
];

export class AppDatabase {
  private readonly db: DatabaseSync;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, "router.db");
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 30000;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.initSchema();
    this.seedProviders();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS provider_configs (
        provider_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        api_key TEXT,
        base_url TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        api_key_hash TEXT NOT NULL UNIQUE,
        key_prefix TEXT NOT NULL,
        load_level TEXT NOT NULL,
        quality_tier TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        total_requests INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS request_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT,
        project_name TEXT,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        quality_tier TEXT NOT NULL,
        load_level TEXT NOT NULL,
        fallback_depth INTEGER NOT NULL DEFAULT 0,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL,
        success INTEGER NOT NULL,
        error_code TEXT,
        error_message TEXT,
        streaming INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_request_logs_created_at ON request_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_request_logs_project_id ON request_logs(project_id);
    `);
  }

  private seedProviders(): void {
    const now = new Date().toISOString();
    const insertStmt = this.db.prepare(`
      INSERT OR IGNORE INTO provider_configs (provider_id, name, api_key, base_url, enabled, updated_at)
      VALUES (?, ?, NULL, ?, 1, ?)
    `);

    for (const def of PROVIDER_CATALOG) {
      insertStmt.run(def.id, def.name, def.defaultBaseUrl, now);
    }

    // Optional runtime env seeding if user explicitly injected keys via Megham secrets
    for (const entry of ENV_PROVIDER_KEYS) {
      const val = process.env[entry.envKey]?.trim();
      if (!val) continue;
      if (entry.isUrl) {
        this.db
          .prepare(
            "UPDATE provider_configs SET base_url = ?, updated_at = ? WHERE provider_id = ? AND (base_url IS NULL OR base_url = '')",
          )
          .run(val, now, entry.id);
      } else {
        this.db
          .prepare(
            "UPDATE provider_configs SET api_key = ?, updated_at = ? WHERE provider_id = ? AND (api_key IS NULL OR api_key = '')",
          )
          .run(val, now, entry.id);
      }
    }
  }

  // ── Settings ───────────────────────────────────────────────────────────────

  getOrCreateSessionSecret(envSecret?: string): string {
    if (envSecret && envSecret.length >= 16) {
      return envSecret;
    }
    const row = this.db
      .prepare("SELECT value FROM app_settings WHERE key = 'session_secret'")
      .get() as { value: string } | undefined;
    if (row?.value) return row.value;

    const generated = crypto.randomBytes(32).toString("hex");
    this.db
      .prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('session_secret', ?)")
      .run(generated);
    return generated;
  }

  // ── Users ──────────────────────────────────────────────────────────────────

  countUsers(): number {
    const row = this.db.prepare("SELECT COUNT(*) as cnt FROM users").get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  findUserByUsername(username: string): UserRecord | null {
    const row = this.db
      .prepare("SELECT id, username, password_hash, created_at FROM users WHERE username = ?")
      .get(username) as
      | { id: string; username: string; password_hash: string; created_at: string }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      username: row.username,
      passwordHash: row.password_hash,
      createdAt: row.created_at,
    };
  }

  findUserById(id: string): UserRecord | null {
    const row = this.db
      .prepare("SELECT id, username, password_hash, created_at FROM users WHERE id = ?")
      .get(id) as
      | { id: string; username: string; password_hash: string; created_at: string }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      username: row.username,
      passwordHash: row.password_hash,
      createdAt: row.created_at,
    };
  }

  createInitialUser(username: string, passwordHash: string): UserRecord {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    // Atomic check inside transaction so bootstrap only succeeds once
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const count = this.countUsers();
      if (count > 0) {
        throw new Error("Account already exists");
      }
      this.db
        .prepare("INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)")
        .run(id, username, passwordHash, createdAt);
      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
    return { id, username, passwordHash, createdAt };
  }

  updateUserPassword(userId: string, newPasswordHash: string): void {
    this.db
      .prepare("UPDATE users SET password_hash = ? WHERE id = ?")
      .run(newPasswordHash, userId);
  }

  // ── Providers ──────────────────────────────────────────────────────────────

  listProviders(): ProviderConfigRecord[] {
    const rows = this.db
      .prepare(
        "SELECT provider_id, name, api_key, base_url, enabled, updated_at FROM provider_configs",
      )
      .all() as Array<{
      provider_id: string;
      name: string;
      api_key: string | null;
      base_url: string | null;
      enabled: number;
      updated_at: string;
    }>;

    const map = new Map(rows.map((r) => [r.provider_id, r]));
    return PROVIDER_CATALOG.map((def) => {
      const r = map.get(def.id);
      return {
        providerId: def.id,
        name: def.name,
        apiKey: r?.api_key ?? null,
        baseUrl: r?.base_url ?? def.defaultBaseUrl,
        enabled: r ? Boolean(r.enabled) : true,
        updatedAt: r?.updated_at ?? new Date().toISOString(),
      };
    });
  }

  getProvider(providerId: string): ProviderConfigRecord | null {
    const row = this.db
      .prepare(
        "SELECT provider_id, name, api_key, base_url, enabled, updated_at FROM provider_configs WHERE provider_id = ?",
      )
      .get(providerId) as
      | {
          provider_id: string;
          name: string;
          api_key: string | null;
          base_url: string | null;
          enabled: number;
          updated_at: string;
        }
      | undefined;

    if (!row) return null;
    return {
      providerId: row.provider_id as ProviderId,
      name: row.name,
      apiKey: row.api_key,
      baseUrl: row.base_url,
      enabled: Boolean(row.enabled),
      updatedAt: row.updated_at,
    };
  }

  updateProvider(
    providerId: string,
    patch: { apiKey?: string | null; baseUrl?: string | null; enabled?: boolean },
  ): ProviderConfigRecord | null {
    const existing = this.getProvider(providerId);
    if (!existing) return null;

    const now = new Date().toISOString();
    const nextKey = patch.apiKey !== undefined ? patch.apiKey : existing.apiKey;
    const nextUrl = patch.baseUrl !== undefined ? patch.baseUrl : existing.baseUrl;
    const nextEnabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0;

    this.db
      .prepare(
        "UPDATE provider_configs SET api_key = ?, base_url = ?, enabled = ?, updated_at = ? WHERE provider_id = ?",
      )
      .run(nextKey, nextUrl, nextEnabled, now, providerId);

    return this.getProvider(providerId);
  }

  // ── Projects ───────────────────────────────────────────────────────────────

  listProjects(): ProjectRecord[] {
    const rows = this.db
      .prepare(
        "SELECT id, name, api_key_hash, key_prefix, load_level, quality_tier, enabled, total_requests, total_tokens, created_at, updated_at FROM projects ORDER BY created_at DESC",
      )
      .all() as Array<{
      id: string;
      name: string;
      api_key_hash: string;
      key_prefix: string;
      load_level: string;
      quality_tier: string;
      enabled: number;
      total_requests: number;
      total_tokens: number;
      created_at: string;
      updated_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      apiKeyHash: r.api_key_hash,
      keyPrefix: r.key_prefix,
      loadLevel: r.load_level as LoadLevel,
      qualityTier: r.quality_tier as QualityTier,
      enabled: Boolean(r.enabled),
      totalRequests: Number(r.total_requests),
      totalTokens: Number(r.total_tokens),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  getProjectById(id: string): ProjectRecord | null {
    const row = this.db
      .prepare(
        "SELECT id, name, api_key_hash, key_prefix, load_level, quality_tier, enabled, total_requests, total_tokens, created_at, updated_at FROM projects WHERE id = ?",
      )
      .get(id) as
      | {
          id: string;
          name: string;
          api_key_hash: string;
          key_prefix: string;
          load_level: string;
          quality_tier: string;
          enabled: number;
          total_requests: number;
          total_tokens: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      apiKeyHash: row.api_key_hash,
      keyPrefix: row.key_prefix,
      loadLevel: row.load_level as LoadLevel,
      qualityTier: row.quality_tier as QualityTier,
      enabled: Boolean(row.enabled),
      totalRequests: Number(row.total_requests),
      totalTokens: Number(row.total_tokens),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  findProjectByApiKeyHash(apiKeyHash: string): ProjectRecord | null {
    const row = this.db
      .prepare(
        "SELECT id, name, api_key_hash, key_prefix, load_level, quality_tier, enabled, total_requests, total_tokens, created_at, updated_at FROM projects WHERE api_key_hash = ?",
      )
      .get(apiKeyHash) as
      | {
          id: string;
          name: string;
          api_key_hash: string;
          key_prefix: string;
          load_level: string;
          quality_tier: string;
          enabled: number;
          total_requests: number;
          total_tokens: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      apiKeyHash: row.api_key_hash,
      keyPrefix: row.key_prefix,
      loadLevel: row.load_level as LoadLevel,
      qualityTier: row.quality_tier as QualityTier,
      enabled: Boolean(row.enabled),
      totalRequests: Number(row.total_requests),
      totalTokens: Number(row.total_tokens),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  createProject(input: {
    name: string;
    apiKeyHash: string;
    keyPrefix: string;
    loadLevel: LoadLevel;
    qualityTier: QualityTier;
  }): ProjectRecord {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO projects (id, name, api_key_hash, key_prefix, load_level, quality_tier, enabled, total_requests, total_tokens, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, 0, 0, ?, ?)`,
      )
      .run(id, input.name, input.apiKeyHash, input.keyPrefix, input.loadLevel, input.qualityTier, now, now);

    const created = this.getProjectById(id);
    if (!created) throw new Error("Failed to read created project");
    return created;
  }

  updateProject(
    id: string,
    patch: {
      name?: string;
      loadLevel?: LoadLevel;
      qualityTier?: QualityTier;
      enabled?: boolean;
      apiKeyHash?: string;
      keyPrefix?: string;
    },
  ): ProjectRecord | null {
    const existing = this.getProjectById(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE projects
         SET name = ?, load_level = ?, quality_tier = ?, enabled = ?, api_key_hash = ?, key_prefix = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.loadLevel ?? existing.loadLevel,
        patch.qualityTier ?? existing.qualityTier,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        patch.apiKeyHash ?? existing.apiKeyHash,
        patch.keyPrefix ?? existing.keyPrefix,
        now,
        id,
      );

    return this.getProjectById(id);
  }

  deleteProject(id: string): boolean {
    const res = this.db.prepare("DELETE FROM projects WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  // ── Request Logs & Usage ───────────────────────────────────────────────────

  recordRequestLog(entry: {
    projectId: string | null;
    projectName: string | null;
    providerId: string;
    modelId: string;
    qualityTier: QualityTier;
    loadLevel: LoadLevel;
    fallbackDepth: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    latencyMs: number;
    success: boolean;
    errorCode?: string | null;
    errorMessage?: string | null;
    streaming: boolean;
  }): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO request_logs (
           project_id, project_name, provider_id, model_id, quality_tier, load_level,
           fallback_depth, prompt_tokens, completion_tokens, total_tokens,
           latency_ms, success, error_code, error_message, streaming, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.projectId,
        entry.projectName,
        entry.providerId,
        entry.modelId,
        entry.qualityTier,
        entry.loadLevel,
        entry.fallbackDepth,
        entry.promptTokens,
        entry.completionTokens,
        entry.totalTokens,
        entry.latencyMs,
        entry.success ? 1 : 0,
        entry.errorCode ?? null,
        entry.errorMessage ? entry.errorMessage.slice(0, 400) : null,
        entry.streaming ? 1 : 0,
        now,
      );

    if (entry.projectId) {
      this.db
        .prepare(
          "UPDATE projects SET total_requests = total_requests + 1, total_tokens = total_tokens + ?, updated_at = ? WHERE id = ?",
        )
        .run(entry.totalTokens, now, entry.projectId);
    }
  }

  getRecentLogs(limit = 100, projectId?: string | null): RequestLogRecord[] {
    const safeLimit = Math.min(Math.max(1, limit), 300);
    const sql = projectId
      ? "SELECT * FROM request_logs WHERE project_id = ? ORDER BY id DESC LIMIT ?"
      : "SELECT * FROM request_logs ORDER BY id DESC LIMIT ?";

    const rows = (
      projectId
        ? this.db.prepare(sql).all(projectId, safeLimit)
        : this.db.prepare(sql).all(safeLimit)
    ) as Array<{
      id: number;
      project_id: string | null;
      project_name: string | null;
      provider_id: string;
      model_id: string;
      quality_tier: string;
      load_level: string;
      fallback_depth: number;
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      latency_ms: number;
      success: number;
      error_code: string | null;
      error_message: string | null;
      streaming: number;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: Number(r.id),
      projectId: r.project_id,
      projectName: r.project_name,
      providerId: r.provider_id,
      modelId: r.model_id,
      qualityTier: r.quality_tier as QualityTier,
      loadLevel: r.load_level as LoadLevel,
      fallbackDepth: Number(r.fallback_depth),
      promptTokens: Number(r.prompt_tokens),
      completionTokens: Number(r.completion_tokens),
      totalTokens: Number(r.total_tokens),
      latencyMs: Number(r.latency_ms),
      success: Boolean(r.success),
      errorCode: r.error_code,
      errorMessage: r.error_message,
      streaming: Boolean(r.streaming),
      createdAt: r.created_at,
    }));
  }

  getUsageSummary(): UsageSummary {
    const totals = this.db
      .prepare(
        `SELECT
           COUNT(*) as total_requests,
           COALESCE(SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END), 0) as success_requests,
           COALESCE(SUM(CASE WHEN success = 1 AND fallback_depth > 0 THEN 1 ELSE 0 END), 0) as fallback_saves,
           COALESCE(SUM(total_tokens), 0) as total_tokens,
           COALESCE(AVG(latency_ms), 0) as avg_latency_ms
         FROM request_logs`,
      )
      .get() as {
      total_requests: number;
      success_requests: number;
      fallback_saves: number;
      total_tokens: number;
      avg_latency_ms: number;
    };

    const byProviderRows = this.db
      .prepare(
        `SELECT
           provider_id,
           COUNT(*) as requests,
           COALESCE(SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END), 0) as success_requests,
           COALESCE(SUM(total_tokens), 0) as tokens,
           COALESCE(AVG(latency_ms), 0) as avg_latency_ms
         FROM request_logs
         GROUP BY provider_id
         ORDER BY requests DESC`,
      )
      .all() as Array<{
      provider_id: string;
      requests: number;
      success_requests: number;
      tokens: number;
      avg_latency_ms: number;
    }>;

    const providers = this.listProviders();
    const activeProviders = providers.filter(
      (p) => p.enabled && (p.providerId === "ollama" ? Boolean(p.baseUrl) : Boolean(p.apiKey)),
    ).length;

    const activeProjectsRow = this.db
      .prepare("SELECT COUNT(*) as cnt FROM projects WHERE enabled = 1")
      .get() as { cnt: number };

    return {
      totalRequests: Number(totals?.total_requests ?? 0),
      successRequests: Number(totals?.success_requests ?? 0),
      fallbackSaves: Number(totals?.fallback_saves ?? 0),
      totalTokens: Number(totals?.total_tokens ?? 0),
      avgLatencyMs: Math.round(Number(totals?.avg_latency_ms ?? 0)),
      activeProviders,
      activeProjects: Number(activeProjectsRow?.cnt ?? 0),
      byProvider: byProviderRows.map((r) => ({
        providerId: r.provider_id,
        requests: Number(r.requests),
        successRequests: Number(r.success_requests),
        tokens: Number(r.tokens),
        avgLatencyMs: Math.round(Number(r.avg_latency_ms)),
      })),
    };
  }

  close(): void {
    this.db.close();
  }
}

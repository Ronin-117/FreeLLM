export type LoadLevel = "low" | "medium" | "high";
export type QualityTier = "high" | "balanced" | "fast";

export class AuthError extends Error {
  constructor() {
    super("Authentication required");
    this.name = "AuthError";
  }
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest",
      ...init?.headers,
    },
  });

  if (res.status === 401) {
    throw new AuthError();
  }

  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) {
    throw new Error(data?.error?.message ?? `Request failed (HTTP ${res.status})`);
  }

  return data;
}

export interface SessionInfo {
  authenticated: boolean;
  needsSetup: boolean;
  user: { id: string; username: string } | null;
}

export interface PublicConfig {
  appName: string;
  version: string;
  buildSha?: string | null;
  displayVersion?: string;
  nodeEnv: string;
  needsSetup: boolean;
}

export interface ProviderHealth {
  providerId: string;
  status: "closed" | "open" | "half-open";
  consecutiveFailures: number;
  totalRequests: number;
  totalErrors: number;
  avgLatencyMs: number;
  resetAt: string | null;
  lastError: string | null;
  lastSuccessAt: string | null;
}

export interface ProviderItem {
  id: string;
  name: string;
  tagline: string;
  requiresCard: boolean;
  freeTierSummary: string;
  consoleUrl: string;
  requiresKey: boolean;
  defaultBaseUrl: string;
  baseUrl: string;
  enabled: boolean;
  configured: boolean;
  keyHint: string | null;
  modelsByQuality: Record<QualityTier, string[]>;
  health: ProviderHealth;
  updatedAt: string | null;
}

export interface ChainStep {
  step?: number;
  providerId: string;
  providerName: string;
  modelId: string;
  tier?: QualityTier;
}

export interface ProjectItem {
  id: string;
  name: string;
  keyPrefix: string;
  loadLevel: LoadLevel;
  qualityTier: QualityTier;
  enabled: boolean;
  totalRequests: number;
  totalTokens: number;
  createdAt: string;
  updatedAt?: string;
  chainLength?: number;
  chainPreview?: ChainStep[];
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

export interface RequestLog {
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

export const api = {
  publicConfig: () => apiFetch<PublicConfig>("/api/config/public"),

  auth: {
    session: () => apiFetch<SessionInfo>("/api/auth/session"),
    setup: (username: string, password: string) =>
      apiFetch<{ user: { id: string; username: string } }>("/api/auth/setup", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      }),
    login: (username: string, password: string) =>
      apiFetch<{ user: { id: string; username: string } }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      }),
    logout: () => apiFetch<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  },

  providers: {
    list: () => apiFetch<{ providers: ProviderItem[] }>("/api/providers"),
    save: (id: string, data: { apiKey?: string; baseUrl?: string; enabled?: boolean }) =>
      apiFetch<{ provider: { id: string; enabled: boolean; configured: boolean; keyHint: string | null } }>(
        `/api/providers/${id}`,
        { method: "PUT", body: JSON.stringify(data) },
      ),
    clearKey: (id: string) => apiFetch<{ ok: boolean }>(`/api/providers/${id}/key`, { method: "DELETE" }),
    test: (id: string, data?: { apiKey?: string; baseUrl?: string }) =>
      apiFetch<{ ok: boolean; latencyMs: number; modelCount?: number; error?: string }>(
        `/api/providers/${id}/test`,
        { method: "POST", body: JSON.stringify(data ?? {}) },
      ),
    resetBreaker: (id: string) =>
      apiFetch<{ ok: boolean }>(`/api/providers/${id}/reset-breaker`, { method: "POST" }),
  },

  projects: {
    list: () => apiFetch<{ projects: ProjectItem[] }>("/api/projects"),
    previewChain: (load: LoadLevel, quality: QualityTier) =>
      apiFetch<{ loadLevel: LoadLevel; qualityTier: QualityTier; chain: ChainStep[] }>(
        `/api/projects/preview-chain?load=${load}&quality=${quality}`,
      ),
    create: (data: { name: string; loadLevel: LoadLevel; qualityTier: QualityTier }) =>
      apiFetch<{ project: ProjectItem; apiKey: string }>("/api/projects", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    update: (
      id: string,
      data: { name?: string; loadLevel?: LoadLevel; qualityTier?: QualityTier; enabled?: boolean },
    ) =>
      apiFetch<{ project: ProjectItem }>(`/api/projects/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    rotateKey: (id: string) =>
      apiFetch<{ project: ProjectItem; apiKey: string }>(`/api/projects/${id}/rotate`, {
        method: "POST",
      }),
    remove: (id: string) => apiFetch<{ ok: boolean }>(`/api/projects/${id}`, { method: "DELETE" }),
  },

  usage: {
    summary: () => apiFetch<{ summary: UsageSummary }>("/api/usage/summary"),
    logs: (limit = 100, projectId?: string | null) => {
      const params = new URLSearchParams({ limit: String(limit) });
      if (projectId) params.set("projectId", projectId);
      return apiFetch<{ logs: RequestLog[] }>(`/api/usage/logs?${params.toString()}`);
    },
  },
};

export function formatNumber(n: number): string {
  return n.toLocaleString();
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function timeAgo(iso: string | null): string {
  if (!iso) return "Never";
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

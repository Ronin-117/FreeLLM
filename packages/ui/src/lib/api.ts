/**
 * packages/ui/src/lib/api.ts
 *
 * Type-safe API client — sends GATEWAY_API_KEY as Bearer token.
 *
 * Every request includes: Authorization: Bearer <stored-key>
 * If the server returns 401, we throw an AuthError so the app
 * can redirect to the login page.
 */

import { auth } from "./auth";

const BASE = "/admin/api";

// Sentinel error type so callers can distinguish auth failures
export class AuthError extends Error {
  constructor() {
    super("Unauthorized — invalid or missing API key");
    this.name = "AuthError";
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const key = auth.getKey();

  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      // Include the key if we have one; server will 401 if it's wrong
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...init?.headers,
    },
  });

  if (res.status === 401) {
    // Key is wrong or missing — clear it and signal the app to show login
    auth.clearKey();
    throw new AuthError();
  }

  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      message = body?.error?.message ?? message;
    } catch {
      // non-JSON body — use status text
      message = res.statusText || message;
    }
    throw new Error(message);
  }

  return res.json() as Promise<T>;
}

// ── Types ──────────────────────────────────────────────────────────────────

export interface Provider {
  id: string;
  name: string;
  enabled: boolean;
  strategy: string | null;
  timeoutMs: number;
  maxRetries: number;
  credentialCount: number;
  enabledCredentialCount: number;
  hasHealthyCredentials: boolean;
}

export interface Credential {
  id: string;
  label: string;
  enabled: boolean;
  createdAt: string;
  circuitStatus: "closed" | "open" | "half-open";
  activeRequests: number;
  totalRequests: number;
  totalErrors: number;
  avgLatencyMs: number;
  tokensThisWindow: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
}

export interface UsageSummary {
  totalCredentials: number;
  activeCredentials: number;
  currentMonth: {
    totalRequests: number;
    successRequests: number;
    totalTokens: number;
  };
  byProvider: Record<string, { requests: number; tokens: number; credentials: number }>;
}

export interface CredentialUsage {
  credentialId: string;
  monthly: {
    totalRequests: number;
    successRequests: number;
    totalTokens: number;
    avgLatencyMs: number;
  } | null;
  daily: {
    totalRequests: number;
    successRequests: number;
    totalTokens: number;
    avgLatencyMs: number;
  } | null;
  live: {
    activeRequests: number;
    avgLatencyMs: number;
    tokensThisWindow: number;
    lastSuccessAt: string | null;
    lastFailureAt: string | null;
  } | null;
  recentEvents: UsageEvent[];
}

export interface UsageEvent {
  id: number;
  modelId: string;
  totalTokens: number;
  latencyMs: number;
  success: boolean;
  errorCode: string | null;
  streaming: boolean;
  createdAt: string;
}

export interface GatewayStatus {
  providers: string[];
  uptime: number;
  memoryMb: number;
}

// ── API client ─────────────────────────────────────────────────────────────

export const api = {
  providers: {
    list: () => request<{ providers: Provider[] }>("/providers"),

    update: (id: string, data: Partial<Pick<Provider, "enabled" | "strategy" | "timeoutMs">>) =>
      request<{ provider: Provider }>(`/providers/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),

    credentials: {
      list: (providerId: string) =>
        request<{ credentials: Credential[] }>(`/providers/${providerId}/credentials`),

      add: (providerId: string, data: { label: string; apiKey?: string; baseUrl?: string }) =>
        request<{ id: string; message: string }>(`/providers/${providerId}/credentials`, {
          method: "POST",
          body: JSON.stringify(data),
        }),

      update: (providerId: string, credId: string, data: { label?: string; enabled?: boolean }) =>
        request<{ message: string }>(`/providers/${providerId}/credentials/${credId}`, {
          method: "PATCH",
          body: JSON.stringify(data),
        }),

      remove: (providerId: string, credId: string) =>
        request<{ message: string }>(`/providers/${providerId}/credentials/${credId}`, {
          method: "DELETE",
        }),

      resetBreaker: (providerId: string, credId: string) =>
        request<{ message: string }>(
          `/providers/${providerId}/credentials/${credId}/reset-breaker`,
          {
            method: "POST",
          },
        ),
    },
  },

  usage: {
    summary: () => request<{ summary: UsageSummary }>("/usage/summary"),

    credential: (credId: string) => request<CredentialUsage>(`/usage/credentials/${credId}`),

    events: (credId?: string | null, limit?: number) => {
      const params = new URLSearchParams();
      if (credId) params.set("credentialId", credId);
      if (limit) params.set("limit", String(limit));
      const qs = params.toString();
      return request<{ events: UsageEvent[] }>(`/usage/events${qs ? `?${qs}` : ""}`);
    },
  },

  status: () => request<GatewayStatus>("/status"),
};

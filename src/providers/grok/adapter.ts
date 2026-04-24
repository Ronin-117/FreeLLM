/**
 * src/providers/grok/adapter.ts
 *
 * Grok (xAI) adapter — updated for April 2026.
 *
 * Current models:
 *   grok-3      — flagship, best reasoning
 *   grok-3-mini — fast, cheaper, good for most tasks
 *
 * Free tier: $25/month free credits on new accounts.
 * Get your key: https://console.x.ai
 */

import { ProviderError } from "@/types";
import type {
  AccountCredential,
  HealthCheckResult,
  ModelInfo,
  NormalizedRequest,
  NormalizedResponse,
  ProviderAdapter,
  StreamChunk,
} from "@/types";
import { BaseAdapter } from "../base-adapter";

const GROK_BASE = "https://api.x.ai/v1";

export class GrokAdapter extends BaseAdapter implements ProviderAdapter {
  readonly providerId = "grok";

  async chat(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): Promise<NormalizedResponse> {
    if (credential.keys.kind !== "grok") {
      throw new ProviderError(
        "INVALID_API_KEY",
        "Invalid credential kind for Grok",
        this.providerId,
      );
    }

    const response = await this.fetchWithTimeout(`${GROK_BASE}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credential.keys.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: request.model,
        messages: request.messages,
        temperature: request.temperature,
        max_tokens: request.max_tokens,
        top_p: request.top_p,
        stop: request.stop,
        stream: false,
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new ProviderError(
        this.mapHttpStatus(response.status, body),
        `Grok error ${response.status}: ${body}`,
        this.providerId,
      );
    }

    return response.json() as Promise<NormalizedResponse>;
  }

  async *stream(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): AsyncGenerator<StreamChunk, void, unknown> {
    if (credential.keys.kind !== "grok") {
      throw new ProviderError(
        "INVALID_API_KEY",
        "Invalid credential kind for Grok",
        this.providerId,
      );
    }

    const response = await this.fetchWithTimeout(`${GROK_BASE}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credential.keys.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: request.model,
        messages: request.messages,
        temperature: request.temperature,
        max_tokens: request.max_tokens,
        stream: true,
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new ProviderError(
        this.mapHttpStatus(response.status, body),
        `Grok streaming error ${response.status}: ${body}`,
        this.providerId,
      );
    }

    if (!response.body)
      throw new ProviderError("STREAM_INTERRUPTED", "No response body", this.providerId);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const jsonStr = line.slice(6).trim();
          if (!jsonStr || jsonStr === "[DONE]") continue;
          try {
            yield JSON.parse(jsonStr) as StreamChunk;
          } catch {
            /* skip */
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  /**
   * Live model discovery from xAI's models endpoint.
   * Falls back to static list on error.
   */
  async listModels(credential: AccountCredential): Promise<ModelInfo[]> {
    if (credential.keys.kind !== "grok") return this.staticModels();

    try {
      const res = await this.fetchWithTimeout(
        `${GROK_BASE}/models`,
        { headers: { Authorization: `Bearer ${credential.keys.apiKey}` } },
        5_000,
      );

      if (!res.ok) return this.staticModels();

      const data = (await res.json()) as { data: Array<{ id: string; context_length?: number }> };
      const models = (data.data ?? [])
        .filter((m) => m.id.startsWith("grok-"))
        .map((m) => ({
          id: m.id,
          name: m.id,
          supportsStreaming: true,
          isFree: false, // Free credits, not truly free tier
          contextWindow: m.context_length,
        }));

      return models.length > 0 ? models : this.staticModels();
    } catch {
      return this.staticModels();
    }
  }

  async healthCheck(credential: AccountCredential): Promise<HealthCheckResult> {
    const start = Date.now();
    try {
      await this.chat(
        { model: "grok-3-mini", messages: [{ role: "user", content: "hi" }], max_tokens: 1 },
        credential,
      );
      return { healthy: true, latencyMs: Date.now() - start };
    } catch (err) {
      return { healthy: false, reason: err instanceof ProviderError ? err.message : String(err) };
    }
  }

  private staticModels(): ModelInfo[] {
    return [
      {
        id: "grok-3",
        name: "Grok 3",
        supportsStreaming: true,
        isFree: false,
        contextWindow: 131_072,
      },
      {
        id: "grok-3-mini",
        name: "Grok 3 Mini",
        supportsStreaming: true,
        isFree: false,
        contextWindow: 131_072,
      },
    ];
  }
}

export const grokAdapter = new GrokAdapter();

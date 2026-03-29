/**
 * src/providers/grok/adapter.ts
 *
 * Grok (xAI) adapter.
 *
 * xAI API docs: https://docs.x.ai/api
 *
 * Grok's API is OpenAI-compatible — same protocol, different base URL.
 * This makes it very similar to the OpenRouter adapter.
 *
 * Free tier (as of 2025):
 *   - $25/month free credits for new accounts
 *   - grok-beta: capable model, good for reasoning
 *
 * Get your API key: https://console.x.ai
 */

import { ProviderError } from "@/types";
import type {
  ProviderAdapter,
  NormalizedRequest,
  NormalizedResponse,
  StreamChunk,
  ModelInfo,
  HealthCheckResult,
  AccountCredential,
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
      throw new ProviderError("INVALID_API_KEY", "Invalid credential kind for Grok", this.providerId);
    }

    const response = await this.fetchWithTimeout(
      `${GROK_BASE}/chat/completions`,
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${credential.keys.apiKey}`,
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
      },
    );

    if (!response.ok) {
      const body = await response.text();
      const code = this.mapHttpStatus(response.status, body);
      throw new ProviderError(code, `Grok error ${response.status}: ${body}`, this.providerId);
    }

    return response.json() as Promise<NormalizedResponse>;
  }

  async *stream(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): AsyncGenerator<StreamChunk, void, unknown> {
    if (credential.keys.kind !== "grok") {
      throw new ProviderError("INVALID_API_KEY", "Invalid credential kind for Grok", this.providerId);
    }

    const response = await this.fetchWithTimeout(
      `${GROK_BASE}/chat/completions`,
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${credential.keys.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: request.model,
          messages: request.messages,
          temperature: request.temperature,
          max_tokens: request.max_tokens,
          stream: true,
        }),
      },
    );

    if (!response.ok) {
      const body = await response.text();
      const code = this.mapHttpStatus(response.status, body);
      throw new ProviderError(code, `Grok streaming error ${response.status}: ${body}`, this.providerId);
    }

    if (!response.body) {
      throw new ProviderError("STREAM_INTERRUPTED", "No response body", this.providerId);
    }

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
            // Skip malformed chunks
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  async listModels(_credential: AccountCredential): Promise<ModelInfo[]> {
    return [
      {
        id: "grok-beta",
        name: "Grok Beta",
        supportsStreaming: true,
        isFree: false, // Free credits, not truly free tier
        contextWindow: 131_072,
      },
      {
        id: "grok-2",
        name: "Grok 2",
        supportsStreaming: true,
        isFree: false,
        contextWindow: 131_072,
      },
    ];
  }

  async healthCheck(credential: AccountCredential): Promise<HealthCheckResult> {
    const start = Date.now();
    try {
      await this.chat(
        { model: "grok-beta", messages: [{ role: "user", content: "hi" }], max_tokens: 1 },
        credential,
      );
      return { healthy: true, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        healthy: false,
        reason: err instanceof ProviderError ? err.message : String(err),
      };
    }
  }
}

export const grokAdapter = new GrokAdapter();

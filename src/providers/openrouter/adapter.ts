/**
 * src/providers/openrouter/adapter.ts
 *
 * OpenRouter adapter with live model discovery.
 *
 * Free models on OpenRouter have pricing.prompt === "0" and
 * pricing.completion === "0". We fetch these live so the list
 * is always current — OpenRouter adds new free models regularly.
 *
 * Current notable free models (April 2026):
 *   meta-llama/llama-4-maverick:free  — Llama 4, very capable
 *   meta-llama/llama-4-scout:free     — Llama 4 Scout, fast
 *   deepseek/deepseek-r1:free         — DeepSeek R1, reasoning
 *   deepseek/deepseek-chat-v3-0324:free — DeepSeek V3
 *   google/gemini-2.5-pro-exp-03-25:free — Gemini 2.5 Pro via OR
 *   mistralai/mistral-small-3.1-24b-instruct:free
 *   nvidia/llama-3.1-nemotron-nano-8b-v1:free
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

const OPENROUTER_BASE = "https://openrouter.ai/api/v1";

interface OpenRouterModel {
  id: string;
  name: string;
  context_length?: number;
  pricing?: {
    prompt: string;
    completion: string;
  };
}

export class OpenRouterAdapter extends BaseAdapter implements ProviderAdapter {
  readonly providerId = "openrouter";

  async chat(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): Promise<NormalizedResponse> {
    if (credential.keys.kind !== "openrouter") {
      throw new ProviderError(
        "INVALID_API_KEY",
        "Invalid credential kind for OpenRouter",
        this.providerId,
      );
    }

    const response = await this.fetchWithTimeout(`${OPENROUTER_BASE}/chat/completions`, {
      method: "POST",
      headers: this.buildHeaders(credential.keys.apiKey),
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
      const code = this.mapHttpStatus(response.status, body);
      throw new ProviderError(
        code,
        `OpenRouter error ${response.status}: ${body}`,
        this.providerId,
      );
    }

    return response.json() as Promise<NormalizedResponse>;
  }

  async *stream(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): AsyncGenerator<StreamChunk, void, unknown> {
    if (credential.keys.kind !== "openrouter") {
      throw new ProviderError(
        "INVALID_API_KEY",
        "Invalid credential kind for OpenRouter",
        this.providerId,
      );
    }

    const response = await this.fetchWithTimeout(`${OPENROUTER_BASE}/chat/completions`, {
      method: "POST",
      headers: this.buildHeaders(credential.keys.apiKey),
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
      const code = this.mapHttpStatus(response.status, body);
      throw new ProviderError(
        code,
        `OpenRouter streaming error ${response.status}: ${body}`,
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
   * Live model discovery — fetches all models from OpenRouter and filters
   * to those with zero cost (free tier).
   */
  async listModels(credential: AccountCredential): Promise<ModelInfo[]> {
    if (credential.keys.kind !== "openrouter") return this.staticModels();

    try {
      const res = await this.fetchWithTimeout(
        `${OPENROUTER_BASE}/models`,
        { headers: this.buildHeaders(credential.keys.apiKey) },
        10_000,
      );

      if (!res.ok) return this.staticModels();

      const data = (await res.json()) as { data: OpenRouterModel[] };
      const freeModels = (data.data ?? []).filter(
        (m) => m.pricing?.prompt === "0" && m.pricing?.completion === "0",
      );

      const models: ModelInfo[] = freeModels.map((m) => ({
        id: m.id,
        name: m.name ?? m.id,
        supportsStreaming: true,
        isFree: true,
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
        {
          model: "meta-llama/llama-4-scout:free",
          messages: [{ role: "user", content: "hi" }],
          max_tokens: 1,
        },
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
        id: "meta-llama/llama-4-maverick:free",
        name: "Llama 4 Maverick (Free)",
        supportsStreaming: true,
        isFree: true,
      },
      {
        id: "meta-llama/llama-4-scout:free",
        name: "Llama 4 Scout (Free)",
        supportsStreaming: true,
        isFree: true,
      },
      {
        id: "deepseek/deepseek-r1:free",
        name: "DeepSeek R1 (Free)",
        supportsStreaming: true,
        isFree: true,
      },
      {
        id: "deepseek/deepseek-chat-v3-0324:free",
        name: "DeepSeek V3 Chat (Free)",
        supportsStreaming: true,
        isFree: true,
      },
      {
        id: "google/gemini-2.5-pro-exp-03-25:free",
        name: "Gemini 2.5 Pro via OR (Free)",
        supportsStreaming: true,
        isFree: true,
      },
      {
        id: "mistralai/mistral-small-3.1-24b-instruct:free",
        name: "Mistral Small 3.1 (Free)",
        supportsStreaming: true,
        isFree: true,
      },
      {
        id: "nvidia/llama-3.1-nemotron-nano-8b-v1:free",
        name: "Nemotron Nano 8B (Free)",
        supportsStreaming: true,
        isFree: true,
      },
    ];
  }

  private buildHeaders(apiKey: string): Record<string, string> {
    return {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://github.com/your-org/llm-gateway",
      "X-Title": "LLM Gateway",
    };
  }
}

export const openRouterAdapter = new OpenRouterAdapter();

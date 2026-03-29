/**
 * src/providers/openrouter/adapter.ts
 *
 * OpenRouter adapter — OpenRouter speaks OpenAI's protocol natively,
 * so this is the simplest adapter. Most of the work is just forwarding.
 *
 * OpenRouter docs: https://openrouter.ai/docs
 *
 * OpenRouter is a meta-provider — it routes to Claude, Llama, Mistral,
 * Gemini, and 50+ other models using a single API key. Their free tier
 * includes many models with daily rate limits.
 *
 * Key differences from OpenAI:
 *   - Base URL: https://openrouter.ai/api/v1
 *   - Requires HTTP-Referer header (we set it to the gateway URL)
 *   - Model IDs are namespaced: "meta-llama/llama-3.1-8b-instruct:free"
 *   - Free models have ":free" suffix
 *
 * Because the protocol is OpenAI-compatible, we can forward the request
 * almost unchanged — just swap the URL and add the required headers.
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

const OPENROUTER_BASE = "https://openrouter.ai/api/v1";

export class OpenRouterAdapter extends BaseAdapter implements ProviderAdapter {
  readonly providerId = "openrouter";

  async chat(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): Promise<NormalizedResponse> {
    if (credential.keys.kind !== "openrouter") {
      throw new ProviderError("INVALID_API_KEY", "Invalid credential kind for OpenRouter", this.providerId);
    }

    const response = await this.fetchWithTimeout(
      `${OPENROUTER_BASE}/chat/completions`,
      {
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
      },
    );

    if (!response.ok) {
      const body = await response.text();
      const code = this.mapHttpStatus(response.status, body);
      throw new ProviderError(code, `OpenRouter error ${response.status}: ${body}`, this.providerId);
    }

    // OpenRouter returns OpenAI-compatible JSON — cast directly
    return response.json() as Promise<NormalizedResponse>;
  }

  async *stream(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): AsyncGenerator<StreamChunk, void, unknown> {
    if (credential.keys.kind !== "openrouter") {
      throw new ProviderError("INVALID_API_KEY", "Invalid credential kind for OpenRouter", this.providerId);
    }

    const response = await this.fetchWithTimeout(
      `${OPENROUTER_BASE}/chat/completions`,
      {
        method: "POST",
        headers: this.buildHeaders(credential.keys.apiKey),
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
      throw new ProviderError(code, `OpenRouter streaming error ${response.status}: ${body}`, this.providerId);
    }

    if (!response.body) {
      throw new ProviderError("STREAM_INTERRUPTED", "No response body", this.providerId);
    }

    // OpenRouter streams OpenAI-compatible SSE — parse and forward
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
    // Free models available on OpenRouter (as of 2025)
    return [
      { id: "meta-llama/llama-3.1-8b-instruct:free",    name: "Llama 3.1 8B (Free)",    supportsStreaming: true, isFree: true },
      { id: "meta-llama/llama-3.2-3b-instruct:free",    name: "Llama 3.2 3B (Free)",    supportsStreaming: true, isFree: true },
      { id: "google/gemma-2-9b-it:free",                 name: "Gemma 2 9B (Free)",       supportsStreaming: true, isFree: true },
      { id: "mistralai/mistral-7b-instruct:free",        name: "Mistral 7B (Free)",       supportsStreaming: true, isFree: true },
      { id: "qwen/qwen-2-7b-instruct:free",              name: "Qwen 2 7B (Free)",        supportsStreaming: true, isFree: true },
    ];
  }

  async healthCheck(credential: AccountCredential): Promise<HealthCheckResult> {
    const start = Date.now();
    try {
      await this.chat(
        {
          model: "meta-llama/llama-3.2-3b-instruct:free",
          messages: [{ role: "user", content: "hi" }],
          max_tokens: 1,
        },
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

  private buildHeaders(apiKey: string): Record<string, string> {
    return {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      // OpenRouter requires these headers
      "HTTP-Referer": "https://github.com/your-org/llm-gateway",
      "X-Title": "LLM Gateway",
    };
  }
}

export const openRouterAdapter = new OpenRouterAdapter();

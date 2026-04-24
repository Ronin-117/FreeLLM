/**
 * src/providers/ollama/adapter.ts
 *
 * Ollama adapter — connects to a local or remote Ollama instance.
 *
 * Ollama docs: https://github.com/ollama/ollama/blob/main/docs/api.md
 *
 * Ollama runs locally on your machine and serves any open-source model
 * (Llama, Mistral, Gemma, Phi, etc.) via a REST API. It's the "free"
 * option with no API key required — just CPU/GPU resources.
 *
 * Ollama's API is mostly OpenAI-compatible via its /v1/ endpoints,
 * but the native /api/chat endpoint gives more control and is more
 * stable across versions. We use the native endpoint.
 *
 * Key differences:
 *   - No API key needed (or optional if you've added auth)
 *   - baseUrl is configurable (default: http://localhost:11434)
 *   - Models must be pulled first: `ollama pull llama3.2`
 *   - Streaming format is newline-delimited JSON (not SSE)
 *
 * This adapter lets you route requests to your local machine,
 * a Raspberry Pi on your LAN, or a remote Ollama server.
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

const DEFAULT_BASE_URL = "http://localhost:11434";

// ── Ollama API types ───────────────────────────────────────────────────────

interface OllamaMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface OllamaChatRequest {
  model: string;
  messages: OllamaMessage[];
  stream: boolean;
  options?: {
    temperature?: number;
    num_predict?: number;
    top_p?: number;
    stop?: string[];
  };
}

interface OllamaChatResponse {
  model: string;
  message: OllamaMessage;
  done: boolean;
  done_reason?: string;
  eval_count?: number;
  prompt_eval_count?: number;
}

interface OllamaModel {
  name: string;
  size: number;
}

// ── Adapter ────────────────────────────────────────────────────────────────

export class OllamaAdapter extends BaseAdapter implements ProviderAdapter {
  readonly providerId = "ollama";

  async chat(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): Promise<NormalizedResponse> {
    if (credential.keys.kind !== "ollama") {
      throw new ProviderError(
        "INVALID_API_KEY",
        "Invalid credential kind for Ollama",
        this.providerId,
      );
    }

    const baseUrl = credential.keys.baseUrl ?? DEFAULT_BASE_URL;
    const ollamaReq: OllamaChatRequest = this.toOllamaRequest(request, false);

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (credential.keys.apiKey) {
      headers.Authorization = `Bearer ${credential.keys.apiKey}`;
    }

    const response = await this.fetchWithTimeout(
      `${baseUrl}/api/chat`,
      { method: "POST", headers, body: JSON.stringify(ollamaReq) },
      60_000, // Ollama can be slow on first request (model loading)
    );

    if (!response.ok) {
      const body = await response.text();
      if (response.status === 404) {
        throw new ProviderError(
          "MODEL_NOT_FOUND",
          `Model '${request.model}' not found in Ollama. Run: ollama pull ${request.model}`,
          this.providerId,
        );
      }
      const code = this.mapHttpStatus(response.status, body);
      throw new ProviderError(code, `Ollama error ${response.status}: ${body}`, this.providerId);
    }

    const data = (await response.json()) as OllamaChatResponse;
    return this.fromOllamaResponse(data, request.model);
  }

  async *stream(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): AsyncGenerator<StreamChunk, void, unknown> {
    if (credential.keys.kind !== "ollama") {
      throw new ProviderError(
        "INVALID_API_KEY",
        "Invalid credential kind for Ollama",
        this.providerId,
      );
    }

    const baseUrl = credential.keys.baseUrl ?? DEFAULT_BASE_URL;
    const ollamaReq: OllamaChatRequest = this.toOllamaRequest(request, true);
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (credential.keys.apiKey) {
      headers.Authorization = `Bearer ${credential.keys.apiKey}`;
    }

    const response = await this.fetchWithTimeout(
      `${baseUrl}/api/chat`,
      { method: "POST", headers, body: JSON.stringify(ollamaReq) },
      60_000,
    );

    if (!response.ok || !response.body) {
      const body = response.body ? await response.text() : "No body";
      throw new ProviderError("PROVIDER_DOWN", `Ollama streaming error: ${body}`, this.providerId);
    }

    const completionId = this.generateId();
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
          if (!line.trim()) continue;
          try {
            const chunk = JSON.parse(line) as OllamaChatResponse;
            yield {
              object: "chat.completion.chunk",
              id: completionId,
              created: Math.floor(Date.now() / 1000),
              model: request.model,
              choices: [
                {
                  index: 0,
                  delta: { content: chunk.message?.content ?? "" },
                  finish_reason: chunk.done ? "stop" : null,
                },
              ],
            };
            if (chunk.done) return;
          } catch {
            // Skip malformed lines
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  async listModels(credential: AccountCredential): Promise<ModelInfo[]> {
    if (credential.keys.kind !== "ollama") return [];
    const baseUrl = credential.keys.baseUrl ?? DEFAULT_BASE_URL;

    try {
      const response = await this.fetchWithTimeout(`${baseUrl}/api/tags`, {}, 5_000);
      if (!response.ok) return [];

      const data = (await response.json()) as { models: OllamaModel[] };
      return (data.models ?? []).map((m) => ({
        id: m.name,
        name: m.name,
        supportsStreaming: true,
        isFree: true, // Local = always free
      }));
    } catch {
      return [];
    }
  }

  async healthCheck(credential: AccountCredential): Promise<HealthCheckResult> {
    if (credential.keys.kind !== "ollama") {
      return { healthy: false, reason: "Invalid credential kind" };
    }
    const baseUrl = credential.keys.baseUrl ?? DEFAULT_BASE_URL;
    const start = Date.now();
    try {
      const response = await this.fetchWithTimeout(`${baseUrl}/api/tags`, {}, 5_000);
      if (!response.ok) {
        return { healthy: false, reason: `Ollama returned ${response.status}` };
      }
      return { healthy: true, latencyMs: Date.now() - start };
    } catch (err) {
      return { healthy: false, reason: `Cannot reach Ollama at ${baseUrl}: ${String(err)}` };
    }
  }

  // ── Translation ────────────────────────────────────────────────────────

  private toOllamaRequest(request: NormalizedRequest, stream: boolean): OllamaChatRequest {
    return {
      model: request.model,
      messages: request.messages as OllamaMessage[],
      stream,
      options: {
        temperature: request.temperature,
        num_predict: request.max_tokens,
        top_p: request.top_p,
        stop: Array.isArray(request.stop)
          ? request.stop
          : request.stop
            ? [request.stop]
            : undefined,
      },
    };
  }

  private fromOllamaResponse(data: OllamaChatResponse, model: string): NormalizedResponse {
    return {
      object: "chat.completion",
      id: this.generateId(),
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: data.message.content },
          finish_reason: data.done_reason === "stop" ? "stop" : "length",
        },
      ],
      usage: {
        prompt_tokens: data.prompt_eval_count ?? 0,
        completion_tokens: data.eval_count ?? 0,
        total_tokens: (data.prompt_eval_count ?? 0) + (data.eval_count ?? 0),
      },
    };
  }
}

export const ollamaAdapter = new OllamaAdapter();

/**
 * src/providers/gemini/adapter.ts
 *
 * Google Gemini adapter — updated for April 2026.
 *
 * Current free-tier models:
 *   gemini-2.5-pro        — most capable, 5 RPM / 100 RPD
 *   gemini-2.5-flash      — fast+smart, 10 RPM / 250 RPD  ← default
 *   gemini-2.5-flash-lite — fastest, 15 RPM / 1000 RPD
 *
 * Retired (do NOT use):
 *   gemini-2.0-flash-exp  — retired March 3, 2026 → returns 404
 *   gemini-2.0-flash      — deprecated Feb 2026
 *   gemini-1.5-*          — still works but old generation
 *
 * Live model discovery:
 *   GET /v1beta/models?key=<key> returns all models the key can access.
 *   We filter for those supporting generateContent + free pricing.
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

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

interface GeminiContent {
  role: "user" | "model";
  parts: Array<{ text: string }>;
}

interface GeminiRequest {
  contents: GeminiContent[];
  systemInstruction?: { parts: Array<{ text: string }> };
  generationConfig?: {
    temperature?: number;
    maxOutputTokens?: number;
    topP?: number;
    stopSequences?: string[];
  };
}

interface GeminiResponse {
  candidates: Array<{
    content: { role: string; parts: Array<{ text: string }> };
    finishReason: string;
  }>;
  usageMetadata?: {
    promptTokenCount: number;
    candidatesTokenCount: number;
    totalTokenCount: number;
  };
}

interface GeminiModelListResponse {
  models: Array<{
    name: string; // "models/gemini-2.5-flash"
    displayName: string;
    supportedGenerationMethods: string[];
    inputTokenLimit?: number;
  }>;
}

export class GeminiAdapter extends BaseAdapter implements ProviderAdapter {
  readonly providerId = "gemini";

  async chat(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): Promise<NormalizedResponse> {
    if (credential.keys.kind !== "gemini") {
      throw new ProviderError(
        "INVALID_API_KEY",
        "Invalid credential kind for Gemini",
        this.providerId,
      );
    }

    const apiKey = credential.keys.apiKey;
    const url = `${GEMINI_BASE}/models/${request.model}:generateContent?key=${apiKey}`;

    const response = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(this.toGeminiRequest(request)),
    });

    if (!response.ok) {
      const body = await response.text();
      const code = this.mapHttpStatus(response.status, body);
      const retryAfter =
        response.status === 429
          ? Number.parseInt(response.headers.get("Retry-After") ?? "60") * 1000
          : undefined;
      throw new ProviderError(
        code,
        `Gemini API error ${response.status}: ${body}`,
        this.providerId,
        retryAfter,
      );
    }

    const data = (await response.json()) as GeminiResponse;
    return this.fromGeminiResponse(data, request.model);
  }

  async *stream(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): AsyncGenerator<StreamChunk, void, unknown> {
    if (credential.keys.kind !== "gemini") {
      throw new ProviderError(
        "INVALID_API_KEY",
        "Invalid credential kind for Gemini",
        this.providerId,
      );
    }

    const apiKey = credential.keys.apiKey;
    const url = `${GEMINI_BASE}/models/${request.model}:streamGenerateContent?key=${apiKey}&alt=sse`;

    const response = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(this.toGeminiRequest(request)),
    });

    if (!response.ok) {
      const body = await response.text();
      const code = this.mapHttpStatus(response.status, body);
      throw new ProviderError(
        code,
        `Gemini streaming error ${response.status}: ${body}`,
        this.providerId,
      );
    }

    if (!response.body) {
      throw new ProviderError("STREAM_INTERRUPTED", "Gemini response has no body", this.providerId);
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
          if (!line.startsWith("data: ")) continue;
          const jsonStr = line.slice(6).trim();
          if (!jsonStr || jsonStr === "[DONE]") continue;
          try {
            const chunk = JSON.parse(jsonStr) as GeminiResponse;
            const text = chunk.candidates[0]?.content?.parts[0]?.text ?? "";
            const finishReason = chunk.candidates[0]?.finishReason;
            yield {
              object: "chat.completion.chunk",
              id: completionId,
              created: Math.floor(Date.now() / 1000),
              model: request.model,
              choices: [
                {
                  index: 0,
                  delta: { content: text },
                  finish_reason: finishReason === "STOP" ? "stop" : null,
                },
              ],
            };
          } catch {
            /* skip malformed chunk */
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  /**
   * Live model discovery — calls Gemini's ListModels API.
   * Falls back to the known-good static list on any error.
   */
  async listModels(credential: AccountCredential): Promise<ModelInfo[]> {
    if (credential.keys.kind !== "gemini") return this.staticModels();

    try {
      const res = await this.fetchWithTimeout(
        `${GEMINI_BASE}/models?key=${credential.keys.apiKey}&pageSize=100`,
        {},
        8_000,
      );

      if (!res.ok) return this.staticModels();

      const data = (await res.json()) as GeminiModelListResponse;

      const liveModels: ModelInfo[] = (data.models ?? [])
        .filter(
          (m) =>
            m.supportedGenerationMethods?.includes("generateContent") &&
            // Only include chat-capable models (skip embedding, imagen, etc.)
            !m.name.includes("embedding") &&
            !m.name.includes("imagen") &&
            !m.name.includes("veo") &&
            !m.name.includes("aqa"),
        )
        .map((m) => {
          // Strip "models/" prefix → "gemini-2.5-flash"
          const id = m.name.replace("models/", "");
          return {
            id,
            name: m.displayName ?? id,
            supportsStreaming: true,
            isFree: true, // All models listed are accessible with the key
            contextWindow: m.inputTokenLimit,
          };
        });

      return liveModels.length > 0 ? liveModels : this.staticModels();
    } catch {
      return this.staticModels();
    }
  }

  async healthCheck(credential: AccountCredential): Promise<HealthCheckResult> {
    const start = Date.now();
    try {
      await this.chat(
        {
          model: "gemini-2.5-flash-lite",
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

  /**
   * Known-good free-tier models as of April 2026.
   * Used as fallback when live discovery fails.
   */
  private staticModels(): ModelInfo[] {
    return [
      {
        id: "gemini-2.5-pro",
        name: "Gemini 2.5 Pro",
        supportsStreaming: true,
        isFree: true,
        contextWindow: 1_048_576,
      },
      {
        id: "gemini-2.5-flash",
        name: "Gemini 2.5 Flash",
        supportsStreaming: true,
        isFree: true,
        contextWindow: 1_048_576,
      },
      {
        id: "gemini-2.5-flash-lite",
        name: "Gemini 2.5 Flash Lite",
        supportsStreaming: true,
        isFree: true,
        contextWindow: 1_048_576,
      },
    ];
  }

  private toGeminiRequest(request: NormalizedRequest): GeminiRequest {
    const systemMessages = request.messages.filter((m) => m.role === "system");
    const chatMessages = request.messages.filter((m) => m.role !== "system");

    const contents: GeminiContent[] = chatMessages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));

    const geminiReq: GeminiRequest = { contents };

    if (systemMessages.length > 0) {
      geminiReq.systemInstruction = {
        parts: systemMessages.map((m) => ({ text: m.content })),
      };
    }

    geminiReq.generationConfig = {
      temperature: request.temperature,
      maxOutputTokens: request.max_tokens,
      topP: request.top_p,
      stopSequences: Array.isArray(request.stop)
        ? request.stop
        : request.stop
          ? [request.stop]
          : undefined,
    };

    return geminiReq;
  }

  private fromGeminiResponse(data: GeminiResponse, model: string): NormalizedResponse {
    const text = data.candidates[0]?.content?.parts[0]?.text ?? "";
    const finishReason = data.candidates[0]?.finishReason;
    return {
      object: "chat.completion",
      id: this.generateId(),
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: text },
          finish_reason:
            finishReason === "STOP" ? "stop" : finishReason === "MAX_TOKENS" ? "length" : null,
        },
      ],
      usage: {
        prompt_tokens: data.usageMetadata?.promptTokenCount ?? 0,
        completion_tokens: data.usageMetadata?.candidatesTokenCount ?? 0,
        total_tokens: data.usageMetadata?.totalTokenCount ?? 0,
      },
    };
  }
}

export const geminiAdapter = new GeminiAdapter();

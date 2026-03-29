/**
 * src/providers/gemini/adapter.ts
 *
 * Google Gemini adapter — translates between OpenAI format and Gemini's API.
 *
 * Gemini API docs: https://ai.google.dev/api/generate-content
 *
 * Key translation differences:
 * ─────────────────────────────
 * OpenAI uses:      { role: "user", content: "Hello" }
 * Gemini uses:      { role: "user", parts: [{ text: "Hello" }] }
 *
 * OpenAI "system" messages are top-level in messages array.
 * Gemini puts system content in a separate "systemInstruction" field.
 *
 * OpenAI streaming uses SSE with "data: <json>" chunks.
 * Gemini streaming returns newline-delimited JSON objects.
 *
 * All of these differences are hidden inside this file.
 * The rest of the system never knows Gemini exists.
 *
 * Free tier models (as of 2025):
 *   - gemini-2.0-flash-exp: Fast, free, very capable
 *   - gemini-1.5-flash:     Fast, free
 *   - gemini-1.5-pro:       Slower, limited free quota
 */

import { ProviderError } from "@/types";
import type {
  ProviderAdapter,
  NormalizedRequest,
  NormalizedResponse,
  StreamChunk,
  ChatMessage,
  ModelInfo,
  HealthCheckResult,
  AccountCredential,
} from "@/types";
import { BaseAdapter } from "../base-adapter";

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

// ── Gemini API types (internal, not exported) ──────────────────────────────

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

// ── Adapter ────────────────────────────────────────────────────────────────

export class GeminiAdapter extends BaseAdapter implements ProviderAdapter {
  readonly providerId = "gemini";

  async chat(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): Promise<NormalizedResponse> {
    if (credential.keys.kind !== "gemini") {
      throw new ProviderError("INVALID_API_KEY", "Invalid credential kind for Gemini", this.providerId);
    }

    const apiKey = credential.keys.apiKey;
    const url = `${GEMINI_BASE}/models/${request.model}:generateContent?key=${apiKey}`;
    const geminiRequest = this.toGeminiRequest(request);

    const response = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(geminiRequest),
    });

    if (!response.ok) {
      const body = await response.text();
      const code = this.mapHttpStatus(response.status, body);
      const retryAfter = response.status === 429
        ? parseInt(response.headers.get("Retry-After") ?? "60") * 1000
        : undefined;
      throw new ProviderError(code, `Gemini API error ${response.status}: ${body}`, this.providerId, retryAfter);
    }

    const data = await response.json() as GeminiResponse;
    return this.fromGeminiResponse(data, request.model);
  }

  async *stream(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): AsyncGenerator<StreamChunk, void, unknown> {
    if (credential.keys.kind !== "gemini") {
      throw new ProviderError("INVALID_API_KEY", "Invalid credential kind for Gemini", this.providerId);
    }

    const apiKey = credential.keys.apiKey;
    const url = `${GEMINI_BASE}/models/${request.model}:streamGenerateContent?key=${apiKey}&alt=sse`;
    const geminiRequest = this.toGeminiRequest(request);

    const response = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(geminiRequest),
    });

    if (!response.ok) {
      const body = await response.text();
      const code = this.mapHttpStatus(response.status, body);
      throw new ProviderError(code, `Gemini streaming error ${response.status}: ${body}`, this.providerId);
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
              choices: [{
                index: 0,
                delta: { content: text },
                finish_reason: finishReason === "STOP" ? "stop" : null,
              }],
            };
          } catch {
            // Malformed chunk — skip and continue
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  async listModels(_credential: AccountCredential): Promise<ModelInfo[]> {
    return [
      { id: "gemini-2.0-flash-exp", name: "Gemini 2.0 Flash (Experimental)", supportsStreaming: true, isFree: true, contextWindow: 1_048_576 },
      { id: "gemini-1.5-flash",     name: "Gemini 1.5 Flash",                supportsStreaming: true, isFree: true, contextWindow: 1_048_576 },
      { id: "gemini-1.5-flash-8b",  name: "Gemini 1.5 Flash 8B",             supportsStreaming: true, isFree: true, contextWindow: 1_048_576 },
      { id: "gemini-1.5-pro",       name: "Gemini 1.5 Pro",                  supportsStreaming: true, isFree: true, contextWindow: 2_097_152 },
    ];
  }

  async healthCheck(credential: AccountCredential): Promise<HealthCheckResult> {
    const start = Date.now();
    try {
      await this.chat(
        { model: "gemini-1.5-flash", messages: [{ role: "user", content: "hi" }], max_tokens: 1 },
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

  // ── Translation ────────────────────────────────────────────────────────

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

    if (request.temperature !== undefined || request.max_tokens !== undefined) {
      geminiReq.generationConfig = {
        temperature: request.temperature,
        maxOutputTokens: request.max_tokens,
        topP: request.top_p,
        stopSequences: Array.isArray(request.stop)
          ? request.stop
          : request.stop ? [request.stop] : undefined,
      };
    }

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
      choices: [{
        index: 0,
        message: { role: "assistant", content: text },
        finish_reason: finishReason === "STOP" ? "stop" : finishReason === "MAX_TOKENS" ? "length" : null,
      }],
      usage: {
        prompt_tokens: data.usageMetadata?.promptTokenCount ?? 0,
        completion_tokens: data.usageMetadata?.candidatesTokenCount ?? 0,
        total_tokens: data.usageMetadata?.totalTokenCount ?? 0,
      },
    };
  }
}

export const geminiAdapter = new GeminiAdapter();

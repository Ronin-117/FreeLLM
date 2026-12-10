import crypto from "node:crypto";
import type { RouteCandidate } from "@/router/planner";

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: string } };

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export type ToolChoice =
  | "none"
  | "auto"
  | "required"
  | { type: "function"; function: { name: string } };

export interface ResponseFormat {
  type: "text" | "json_object" | "json_schema";
  json_schema?: {
    name?: string;
    description?: string;
    strict?: boolean;
    schema?: Record<string, unknown>;
  };
}

export interface ChatMessage {
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content?: string | ContentPart[] | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
  temperature?: number;
  max_tokens?: number;
  max_completion_tokens?: number;
  top_p?: number;
  stop?: string | string[];
  seed?: number;
  presence_penalty?: number;
  frequency_penalty?: number;
  tools?: ToolDefinition[];
  tool_choice?: ToolChoice;
  response_format?: ResponseFormat;
}

export interface ChatCompletionResponse {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: {
      role: "assistant";
      content: string | null;
      tool_calls?: ToolCall[];
    };
    finish_reason: "stop" | "length" | "tool_calls" | "content_filter" | null;
  }>;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export interface StreamChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: {
      content?: string;
      role?: "assistant";
      tool_calls?: Array<{
        index: number;
        id?: string;
        type?: "function";
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason: "stop" | "length" | "tool_calls" | "content_filter" | null;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export class UpstreamError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "UpstreamError";
  }
}

export function validateOllamaUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Base URL must use http or https");
  }
  return rawUrl.replace(/\/+$/, "");
}

function mapHttpStatusToCode(status: number, body: string): string {
  if (status === 401 || status === 403) return "INVALID_API_KEY";
  if (status === 402) return "PAYMENT_REQUIRED";
  if (status === 429) return "RATE_LIMITED";
  if (status === 404) return "MODEL_NOT_FOUND";
  if (status === 400 && /context|length|token/i.test(body)) return "CONTEXT_TOO_LONG";
  if (status === 400) return "BAD_REQUEST";
  if (status >= 500) return "PROVIDER_DOWN";
  return "UPSTREAM_ERROR";
}

function parseRetryAfter(headers: Headers): number | undefined {
  const raw = headers.get("retry-after") ?? headers.get("x-ratelimit-reset-requests");
  if (!raw) return undefined;

  const trimmed = raw.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, 300_000);
  }

  // Handle durations like "12s" or "1m30s"
  const secMatch = /^(\d+(?:\.\d+)?)s$/i.exec(trimmed);
  if (secMatch?.[1]) {
    const val = Number(secMatch[1]);
    if (Number.isFinite(val) && val > 0) {
      return Math.min(val * 1000, 300_000);
    }
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const diffMs = parsedDate - Date.now();
    if (diffMs > 0) {
      return Math.min(diffMs, 300_000);
    }
  }

  return undefined;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new UpstreamError("TIMEOUT", `Request timed out after ${timeoutMs}ms`, 504);
    }
    throw new UpstreamError(
      "NETWORK_ERROR",
      err instanceof Error ? err.message : String(err),
      503,
    );
  } finally {
    clearTimeout(timer);
  }
}

// ── Gemini Protocol ──────────────────────────────────────────────────────────

type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } }
  | { functionCall: { name: string; args: Record<string, unknown> } }
  | { functionResponse: { name: string; response: Record<string, unknown> } };

function extractTextContent(content: ChatMessage["content"]): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  return content
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("\n");
}

function toGeminiParts(content: ChatMessage["content"]): GeminiPart[] {
  if (!content) return [];
  if (typeof content === "string") {
    return content.length > 0 ? [{ text: content }] : [];
  }

  const parts: GeminiPart[] = [];
  for (const part of content) {
    if (part.type === "text") {
      if (part.text.length > 0) parts.push({ text: part.text });
      continue;
    }
    const url = part.image_url.url;
    const dataMatch = /^data:([^;]+);base64,(.+)$/i.exec(url);
    if (dataMatch?.[1] && dataMatch[2]) {
      parts.push({ inlineData: { mimeType: dataMatch[1], data: dataMatch[2] } });
    } else {
      parts.push({ text: `[Image: ${url}]` });
    }
  }
  return parts;
}

function parseJsonObjectSafe(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { result: parsed };
  } catch {
    return { result: raw };
  }
}

function buildGeminiGenerationConfig(req: ChatRequest): Record<string, unknown> {
  const maxOutputTokens = req.max_tokens ?? req.max_completion_tokens;
  const genCfg: Record<string, unknown> = {
    temperature: req.temperature,
    maxOutputTokens,
    topP: req.top_p,
    stopSequences: Array.isArray(req.stop) ? req.stop : req.stop ? [req.stop] : undefined,
    seed: req.seed,
  };

  if (req.response_format?.type === "json_object") {
    genCfg.responseMimeType = "application/json";
  } else if (req.response_format?.type === "json_schema") {
    genCfg.responseMimeType = "application/json";
    const schema = req.response_format.json_schema?.schema;
    if (schema) {
      const cleaned = { ...schema };
      cleaned.$schema = undefined;
      genCfg.responseSchema = cleaned;
    }
  }
  return genCfg;
}

function buildGeminiToolsConfig(req: ChatRequest): {
  tools?: unknown[];
  toolConfig?: Record<string, unknown>;
} {
  if (!req.tools || req.tools.length === 0) return {};

  const functionDeclarations = req.tools.map((t) => ({
    name: t.function.name,
    description: t.function.description,
    parameters: t.function.parameters,
  }));

  let toolConfig: Record<string, unknown> | undefined;
  if (req.tool_choice === "none") {
    toolConfig = { functionCallingConfig: { mode: "NONE" } };
  } else if (req.tool_choice === "required") {
    toolConfig = { functionCallingConfig: { mode: "ANY" } };
  } else if (req.tool_choice && typeof req.tool_choice === "object") {
    toolConfig = {
      functionCallingConfig: {
        mode: "ANY",
        allowedFunctionNames: [req.tool_choice.function.name],
      },
    };
  } else if (req.tool_choice === "auto") {
    toolConfig = { functionCallingConfig: { mode: "AUTO" } };
  }

  return {
    tools: [{ functionDeclarations }],
    toolConfig,
  };
}

function toGeminiPayload(req: ChatRequest) {
  const systemMsgs = req.messages.filter((m) => m.role === "system" || m.role === "developer");
  const chatMsgs = req.messages.filter((m) => m.role !== "system" && m.role !== "developer");
  const toolNameById = new Map<string, string>();
  const contents: Array<{ role: "user" | "model"; parts: GeminiPart[] }> = [];

  for (const msg of chatMsgs) {
    if (msg.role === "tool") {
      const fnName = msg.name ?? (msg.tool_call_id ? toolNameById.get(msg.tool_call_id) : undefined) ?? "tool";
      const fnPart: GeminiPart = {
        functionResponse: {
          name: fnName,
          response: parseJsonObjectSafe(extractTextContent(msg.content)),
        },
      };
      const prev = contents[contents.length - 1];
      if (prev && prev.role === "user") {
        prev.parts.push(fnPart);
      } else {
        contents.push({ role: "user", parts: [fnPart] });
      }
      continue;
    }

    const parts = toGeminiParts(msg.content);
    if (msg.role === "assistant" && msg.tool_calls) {
      for (const tc of msg.tool_calls) {
        toolNameById.set(tc.id, tc.function.name);
        parts.push({
          functionCall: {
            name: tc.function.name,
            args: parseJsonObjectSafe(tc.function.arguments),
          },
        });
      }
    }

    if (parts.length > 0) {
      const geminiRole: "user" | "model" = msg.role === "assistant" ? "model" : "user";
      const prev = contents[contents.length - 1];
      if (prev && prev.role === geminiRole) {
        prev.parts.push(...parts);
      } else {
        contents.push({
          role: geminiRole,
          parts,
        });
      }
    }
  }

  const toolsMeta = buildGeminiToolsConfig(req);
  const payload: Record<string, unknown> = {
    contents,
    generationConfig: buildGeminiGenerationConfig(req),
    ...toolsMeta,
  };

  if (systemMsgs.length > 0) {
    const sysParts = systemMsgs
      .map((m) => extractTextContent(m.content))
      .filter((txt) => txt.length > 0)
      .map((text) => ({ text }));
    if (sysParts.length > 0) {
      payload.systemInstruction = { parts: sysParts };
    }
  }

  return payload;
}

interface GeminiResponsePart {
  text?: string;
  functionCall?: {
    name?: string;
    args?: Record<string, unknown>;
  };
}

interface GeminiResponsePayload {
  candidates?: Array<{
    content?: { parts?: GeminiResponsePart[] };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

function extractGeminiCandidateOutput(parts: GeminiResponsePart[] | undefined): {
  text: string;
  toolCalls: ToolCall[];
} {
  let text = "";
  const toolCalls: ToolCall[] = [];

  for (const part of parts ?? []) {
    if (typeof part.text === "string") {
      text += part.text;
    }
    if (part.functionCall?.name) {
      toolCalls.push({
        id: `call_${crypto.randomUUID().slice(0, 12)}`,
        type: "function",
        function: {
          name: part.functionCall.name,
          arguments: JSON.stringify(part.functionCall.args ?? {}),
        },
      });
    }
  }

  return { text, toolCalls };
}

function mapGeminiFinishReason(
  finish: string | undefined,
  hasTools: boolean,
): "stop" | "length" | "tool_calls" | "content_filter" | null {
  if (hasTools) return "tool_calls";
  if (finish === "STOP") return "stop";
  if (finish === "MAX_TOKENS") return "length";
  if (finish === "SAFETY" || finish === "RECITATION") return "content_filter";
  return null;
}

async function callGeminiChat(
  candidate: RouteCandidate,
  req: ChatRequest,
  timeoutMs: number,
): Promise<ChatCompletionResponse> {
  const url = `${candidate.baseUrl}/models/${candidate.modelId}:generateContent?key=${encodeURIComponent(candidate.apiKey)}`;
  const res = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(toGeminiPayload(req)),
    },
    timeoutMs,
  );

  if (!res.ok) {
    const body = await res.text();
    throw new UpstreamError(
      mapHttpStatusToCode(res.status, body),
      `Gemini HTTP ${res.status}: ${body.slice(0, 240)}`,
      res.status,
      parseRetryAfter(res.headers),
    );
  }

  const data = (await res.json()) as GeminiResponsePayload & {
    error?: { message?: string; code?: number };
    promptFeedback?: { blockReason?: string };
  };
  if (data.error) {
    throw new UpstreamError(
      data.error.code === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
      `Gemini error: ${data.error.message ?? JSON.stringify(data.error).slice(0, 200)}`,
      data.error.code === 429 ? 429 : 502,
    );
  }
  const firstCandidate = data.candidates?.[0];
  const { text, toolCalls } = extractGeminiCandidateOutput(firstCandidate?.content?.parts);
  if (!firstCandidate || (text.length === 0 && toolCalls.length === 0)) {
    const reason = data.promptFeedback?.blockReason ?? firstCandidate?.finishReason ?? "empty candidates";
    throw new UpstreamError("EMPTY_RESPONSE", `Gemini returned empty completion (${reason})`, 502);
  }
  const finishReason = mapGeminiFinishReason(firstCandidate?.finishReason, toolCalls.length > 0);

  return {
    id: `chatcmpl-${crypto.randomUUID()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: `${candidate.providerId}/${candidate.modelId}`,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: toolCalls.length > 0 && !text ? null : text,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: finishReason,
      },
    ],
    usage: {
      prompt_tokens: data.usageMetadata?.promptTokenCount ?? 0,
      completion_tokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      total_tokens: data.usageMetadata?.totalTokenCount ?? 0,
    },
  };
}

function parseGeminiSseLine(
  line: string,
  completionId: string,
  modelLabel: string,
): StreamChunk | null {
  if (!line.startsWith("data: ")) return null;
  const jsonStr = line.slice(6).trim();
  if (!jsonStr || jsonStr === "[DONE]") return null;

  try {
    const parsed = JSON.parse(jsonStr) as GeminiResponsePayload;
    const cand = parsed.candidates?.[0];
    const { text, toolCalls } = extractGeminiCandidateOutput(cand?.content?.parts);
    const finishReason = mapGeminiFinishReason(cand?.finishReason, toolCalls.length > 0);

    if (!text && toolCalls.length === 0 && !finishReason) return null;

    return {
      id: completionId,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: modelLabel,
      choices: [
        {
          index: 0,
          delta: {
            ...(text ? { content: text } : {}),
            ...(toolCalls.length > 0
              ? {
                  tool_calls: toolCalls.map((tc, index) => ({
                    index,
                    id: tc.id,
                    type: tc.type,
                    function: tc.function,
                  })),
                }
              : {}),
          },
          finish_reason: finishReason,
        },
      ],
      ...(parsed.usageMetadata
        ? {
            usage: {
              prompt_tokens: parsed.usageMetadata.promptTokenCount ?? 0,
              completion_tokens: parsed.usageMetadata.candidatesTokenCount ?? 0,
              total_tokens: parsed.usageMetadata.totalTokenCount ?? 0,
            },
          }
        : {}),
    };
  } catch {
    return null;
  }
}

async function* callGeminiStream(
  candidate: RouteCandidate,
  req: ChatRequest,
  timeoutMs: number,
): AsyncGenerator<StreamChunk, void, unknown> {
  const url = `${candidate.baseUrl}/models/${candidate.modelId}:streamGenerateContent?key=${encodeURIComponent(candidate.apiKey)}&alt=sse`;
  const res = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(toGeminiPayload(req)),
    },
    timeoutMs,
  );

  if (!res.ok) {
    const body = await res.text();
    throw new UpstreamError(
      mapHttpStatusToCode(res.status, body),
      `Gemini HTTP ${res.status}: ${body.slice(0, 240)}`,
      res.status,
      parseRetryAfter(res.headers),
    );
  }

  if (!res.body) {
    throw new UpstreamError("STREAM_INTERRUPTED", "Gemini returned empty stream body", 502);
  }

  const completionId = `chatcmpl-${crypto.randomUUID()}`;
  const modelLabel = `${candidate.providerId}/${candidate.modelId}`;
  const reader = res.body.getReader();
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
        const chunk = parseGeminiSseLine(line, completionId, modelLabel);
        if (chunk) yield chunk;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

// ── OpenAI-Compatible Protocol (Groq, OpenRouter, NVIDIA, Cohere, Mistral, Ollama) ─

function buildOpenAiHeaders(candidate: RouteCandidate): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (candidate.apiKey) {
    headers.Authorization = `Bearer ${candidate.apiKey}`;
  }
  if (candidate.providerId === "openrouter") {
    headers["X-Title"] = "FreeLLM";
  }
  return headers;
}

function buildOpenAiBody(candidate: RouteCandidate, req: ChatRequest, stream: boolean) {
  const normalizedMessages = req.messages.map((m) => ({
    ...m,
    role: m.role === "developer" ? "system" : m.role,
  }));

  const body: Record<string, unknown> = {
    model: candidate.modelId,
    messages: normalizedMessages,
    stream,
  };

  const maxTokens = req.max_tokens ?? req.max_completion_tokens;
  if (req.temperature !== undefined) body.temperature = req.temperature;
  if (maxTokens !== undefined) body.max_tokens = maxTokens;
  if (req.top_p !== undefined) body.top_p = req.top_p;
  if (req.stop !== undefined) body.stop = req.stop;
  if (req.seed !== undefined) body.seed = req.seed;
  if (req.presence_penalty !== undefined) body.presence_penalty = req.presence_penalty;
  if (req.frequency_penalty !== undefined) body.frequency_penalty = req.frequency_penalty;
  if (req.tools !== undefined) body.tools = req.tools;
  if (req.tool_choice !== undefined) body.tool_choice = req.tool_choice;
  if (req.response_format !== undefined) body.response_format = req.response_format;
  if (stream && req.stream_options !== undefined) body.stream_options = req.stream_options;

  return JSON.stringify(body);
}

interface OpenAiChatPayload {
  id?: string;
  error?: {
    message?: string;
    code?: string | number;
    type?: string;
  };
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: ToolCall[];
    };
    finish_reason?: "stop" | "length" | "tool_calls" | "content_filter" | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

async function callOpenAiChat(
  candidate: RouteCandidate,
  req: ChatRequest,
  timeoutMs: number,
): Promise<ChatCompletionResponse> {
  const base = candidate.baseUrl.replace(/\/+$/, "");
  const res = await fetchWithTimeout(
    `${base}/chat/completions`,
    {
      method: "POST",
      headers: buildOpenAiHeaders(candidate),
      body: buildOpenAiBody(candidate, req, false),
    },
    timeoutMs,
  );

  if (!res.ok) {
    const body = await res.text();
    throw new UpstreamError(
      mapHttpStatusToCode(res.status, body),
      `${candidate.providerName} HTTP ${res.status}: ${body.slice(0, 240)}`,
      res.status,
      parseRetryAfter(res.headers),
    );
  }

  const data = (await res.json()) as OpenAiChatPayload;
  if (data.error) {
    const codeNum = typeof data.error.code === "number" ? data.error.code : Number(data.error.code);
    throw new UpstreamError(
      codeNum === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
      `${candidate.providerName} error: ${data.error.message ?? "Upstream returned error payload"}`,
      codeNum === 429 ? 429 : 502,
    );
  }

  const firstChoice = data.choices?.[0];
  const msg = firstChoice?.message;
  const toolCalls = msg?.tool_calls;
  const hasTools = Boolean(toolCalls && toolCalls.length > 0);
  const hasText = typeof msg?.content === "string" && msg.content.length > 0;
  if (!firstChoice || (!hasText && !hasTools)) {
    throw new UpstreamError(
      "EMPTY_RESPONSE",
      `${candidate.providerName} returned empty completion choices`,
      502,
    );
  }

  return {
    id: data.id ?? `chatcmpl-${crypto.randomUUID()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: `${candidate.providerId}/${candidate.modelId}`,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: msg?.content ?? (hasTools ? null : ""),
          ...(hasTools && toolCalls ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: firstChoice.finish_reason ?? (hasTools ? "tool_calls" : "stop"),
      },
    ],
    usage: {
      prompt_tokens: data.usage?.prompt_tokens ?? 0,
      completion_tokens: data.usage?.completion_tokens ?? 0,
      total_tokens: data.usage?.total_tokens ?? 0,
    },
  };
}

function parseOpenAiSseLine(
  line: string,
  fallbackId: string,
  modelLabel: string,
): StreamChunk | null {
  if (!line.startsWith("data: ")) return null;
  const jsonStr = line.slice(6).trim();
  if (!jsonStr || jsonStr === "[DONE]") return null;

  let chunk: {
    id?: string;
    error?: { message?: string; code?: string | number };
    choices?: Array<{
      delta?: {
        content?: string;
        role?: "assistant";
        tool_calls?: Array<{
          index: number;
          id?: string;
          type?: "function";
          function?: { name?: string; arguments?: string };
        }>;
      };
      finish_reason?: "stop" | "length" | "tool_calls" | "content_filter" | null;
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
  };

  try {
    chunk = JSON.parse(jsonStr) as typeof chunk;
  } catch {
    return null;
  }

  if (chunk.error) {
    const codeNum = typeof chunk.error.code === "number" ? chunk.error.code : Number(chunk.error.code);
    throw new UpstreamError(
      codeNum === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
      chunk.error.message ?? "Upstream stream error",
      codeNum === 429 ? 429 : 502,
    );
  }

  try {
    const choice = chunk.choices?.[0];
    if (!choice && !chunk.usage) return null;

    return {
      id: chunk.id ?? fallbackId,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: modelLabel,
      choices: choice
        ? [
            {
              index: 0,
              delta: choice.delta ?? {},
              finish_reason: choice.finish_reason ?? null,
            },
          ]
        : [],
      ...(chunk.usage
        ? {
            usage: {
              prompt_tokens: chunk.usage.prompt_tokens ?? 0,
              completion_tokens: chunk.usage.completion_tokens ?? 0,
              total_tokens: chunk.usage.total_tokens ?? 0,
            },
          }
        : {}),
    };
  } catch {
    return null;
  }
}

async function* callOpenAiStream(
  candidate: RouteCandidate,
  req: ChatRequest,
  timeoutMs: number,
): AsyncGenerator<StreamChunk, void, unknown> {
  const base = candidate.baseUrl.replace(/\/+$/, "");
  const res = await fetchWithTimeout(
    `${base}/chat/completions`,
    {
      method: "POST",
      headers: buildOpenAiHeaders(candidate),
      body: buildOpenAiBody(candidate, req, true),
    },
    timeoutMs,
  );

  if (!res.ok) {
    const body = await res.text();
    throw new UpstreamError(
      mapHttpStatusToCode(res.status, body),
      `${candidate.providerName} HTTP ${res.status}: ${body.slice(0, 240)}`,
      res.status,
      parseRetryAfter(res.headers),
    );
  }

  if (!res.body) {
    throw new UpstreamError(
      "STREAM_INTERRUPTED",
      `${candidate.providerName} returned empty stream`,
      502,
    );
  }

  const fallbackId = `chatcmpl-${crypto.randomUUID()}`;
  const modelLabel = `${candidate.providerId}/${candidate.modelId}`;
  const reader = res.body.getReader();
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
        const parsedChunk = parseOpenAiSseLine(line, fallbackId, modelLabel);
        if (parsedChunk) yield parsedChunk;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function dispatchChat(
  candidate: RouteCandidate,
  req: ChatRequest,
  timeoutMs: number,
): Promise<ChatCompletionResponse> {
  if (candidate.protocol === "gemini") {
    return callGeminiChat(candidate, req, timeoutMs);
  }
  return callOpenAiChat(candidate, req, timeoutMs);
}

export function dispatchStream(
  candidate: RouteCandidate,
  req: ChatRequest,
  timeoutMs: number,
): AsyncGenerator<StreamChunk, void, unknown> {
  if (candidate.protocol === "gemini") {
    return callGeminiStream(candidate, req, timeoutMs);
  }
  return callOpenAiStream(candidate, req, timeoutMs);
}

export async function testProviderKey(params: {
  protocol: "gemini" | "openai";
  baseUrl: string;
  apiKey: string;
  providerId: string;
}): Promise<{ ok: boolean; latencyMs: number; modelCount?: number; error?: string }> {
  const start = Date.now();
  try {
    if (params.protocol === "gemini") {
      const res = await fetchWithTimeout(
        `${params.baseUrl}/models?key=${encodeURIComponent(params.apiKey)}&pageSize=10`,
        {},
        10_000,
      );
      if (!res.ok) {
        const txt = await res.text();
        return { ok: false, latencyMs: Date.now() - start, error: `HTTP ${res.status}: ${txt.slice(0, 160)}` };
      }
      const data = (await res.json()) as { models?: unknown[] };
      return { ok: true, latencyMs: Date.now() - start, modelCount: data.models?.length ?? 0 };
    }

    const base = params.baseUrl.replace(/\/+$/, "");
    const headers: Record<string, string> = {};
    if (params.apiKey) headers.Authorization = `Bearer ${params.apiKey}`;
    const res = await fetchWithTimeout(`${base}/models`, { headers }, 10_000);
    if (!res.ok) {
      const txt = await res.text();
      return { ok: false, latencyMs: Date.now() - start, error: `HTTP ${res.status}: ${txt.slice(0, 160)}` };
    }
    const data = (await res.json()) as { data?: unknown[]; models?: unknown[] };
    const count = data.data?.length ?? data.models?.length ?? 0;
    return { ok: true, latencyMs: Date.now() - start, modelCount: count };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

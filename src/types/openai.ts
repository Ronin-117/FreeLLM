/**
 * src/types/openai.ts
 *
 * OpenAI-compatible schema — the lingua franca of the gateway.
 *
 * Why OpenAI's format?
 * ────────────────────
 * OpenAI defined the de-facto standard for LLM APIs. Every major
 * tool — LangChain, Continue.dev, Open WebUI, Cursor, Aider — speaks
 * this format. By exposing an OpenAI-compatible endpoint, our gateway
 * works with all of them out of the box, zero client changes.
 *
 * How it works:
 *   Client sends OpenAI format → Gateway normalises internally →
 *   Adapter translates to provider format → Response translated back
 *   → Client receives OpenAI format
 *
 * The client never knows it's talking to Gemini or Grok.
 *
 * These types mirror the OpenAI API spec. We define them ourselves
 * (rather than importing @openai/openai) to keep the dependency
 * surface minimal and to only include what we actually use.
 */

// ── Request types ──────────────────────────────────────────────────────────

/**
 * The normalized request that flows through the entire gateway.
 * This is what clients send us, and what adapters receive.
 */
export interface NormalizedRequest {
  /** Model identifier — may be an alias (resolved before reaching adapter) */
  model: string;

  /** The conversation history */
  messages: ChatMessage[];

  /** Whether to stream the response */
  stream?: boolean;

  /** Sampling temperature 0–2. Higher = more creative/random */
  temperature?: number;

  /** Maximum tokens to generate in the response */
  max_tokens?: number;

  /** Top-p nucleus sampling. Alternative to temperature */
  top_p?: number;

  /** Stop sequences — generation stops when any of these are produced */
  stop?: string | string[];

  /** Unique identifier for this request (set by the gateway, not the client) */
  _requestId?: string;
}

export type ChatRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;

  /** The message content. String for text-only messages. */
  content: string;

  /** Optional name for the participant (used in multi-agent scenarios) */
  name?: string;
}

// ── Response types ─────────────────────────────────────────────────────────

/**
 * The normalized non-streaming response.
 * Mirrors OpenAI's ChatCompletion response object exactly.
 */
export interface NormalizedResponse {
  /** Always "chat.completion" */
  object: "chat.completion";

  /** Unique completion ID */
  id: string;

  /** Unix timestamp of when the completion was created */
  created: number;

  /** The model that actually generated this response (may differ from requested) */
  model: string;

  /** One or more completion choices */
  choices: CompletionChoice[];

  /** Token usage statistics */
  usage: TokenUsage;
}

export interface CompletionChoice {
  /** Zero-indexed choice number */
  index: number;

  /** The generated message */
  message: ChatMessage;

  /**
   * Why the model stopped generating:
   *   "stop"         — natural end or stop sequence hit
   *   "length"       — max_tokens reached
   *   "content_filter" — content moderation triggered
   */
  finish_reason: "stop" | "length" | "content_filter" | null;
}

export interface TokenUsage {
  /** Tokens in the input (prompt) */
  prompt_tokens: number;

  /** Tokens in the output (completion) */
  completion_tokens: number;

  /** Total tokens used (prompt + completion) */
  total_tokens: number;
}

// ── Streaming types ────────────────────────────────────────────────────────

/**
 * A single chunk in a streaming response.
 * Mirrors OpenAI's ChatCompletionChunk object.
 *
 * In streaming mode, the client receives many of these via SSE.
 * Each chunk contains a delta — just the new text, not the full response.
 * The client accumulates deltas to build the full message.
 *
 * Example SSE wire format:
 *   data: {"id":"chatcmpl-abc","object":"chat.completion.chunk","choices":[{"delta":{"content":"Hello"}}]}
 *   data: {"id":"chatcmpl-abc","object":"chat.completion.chunk","choices":[{"delta":{"content":" world"}}]}
 *   data: [DONE]
 */
export interface StreamChunk {
  /** Always "chat.completion.chunk" */
  object: "chat.completion.chunk";

  /** Same ID as the eventual full completion */
  id: string;

  /** Unix timestamp */
  created: number;

  /** The model generating this chunk */
  model: string;

  choices: StreamChoice[];
}

export interface StreamChoice {
  index: number;

  /** The new content in this chunk — not the full text so far, just the delta */
  delta: StreamDelta;

  /** null while streaming, set on the final chunk */
  finish_reason: "stop" | "length" | "content_filter" | null;
}

export interface StreamDelta {
  /** Present on first chunk to declare the role */
  role?: ChatRole;

  /** The new text fragment — empty string on first and last chunks */
  content?: string;
}

// ── Error response types ───────────────────────────────────────────────────

/**
 * OpenAI-compatible error response.
 * Every error our gateway returns must use this shape so clients
 * can handle them the same way they handle OpenAI errors.
 */
export interface OpenAIErrorResponse {
  error: {
    message: string;
    type: string;
    code: string | null;
    param: string | null;
  };
}

// ── Models list response ───────────────────────────────────────────────────

export interface ModelsListResponse {
  object: "list";
  data: ModelObject[];
}

export interface ModelObject {
  id: string;
  object: "model";
  created: number;
  owned_by: string;
}

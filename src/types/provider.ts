/**
 * src/types/provider.ts
 *
 * The ProviderAdapter interface — the single most important contract
 * in the entire codebase.
 *
 * Every provider (Gemini, OpenRouter, Grok, Ollama, future ones) must
 * implement this interface. Nothing else in the system cares which
 * provider it's talking to — it only talks to this interface.
 *
 * This is the Adapter pattern:
 * ─────────────────────────────
 * Each external API speaks a different language:
 *   - Gemini has its own request/response format
 *   - OpenRouter is mostly OpenAI-compatible but with quirks
 *   - Grok has its own auth mechanism
 *   - Ollama is local HTTP with a different schema
 *
 * The adapter translates each provider's native language into our
 * normalized internal format (OpenAI-compatible). The rest of the
 * system never knows or cares what's underneath.
 *
 * MNC practice: Program to interfaces, not implementations.
 * The router, pool manager, and quota system all depend on
 * ProviderAdapter — never on GeminiAdapter or OpenRouterAdapter.
 * This means you can add, remove, or swap providers without
 * touching anything outside their own adapter file.
 */

import type { NormalizedRequest, NormalizedResponse, StreamChunk } from "./openai";

// ── Provider identity ──────────────────────────────────────────────────────

/**
 * Every provider must declare what it is and what it supports.
 * This is used by the admin UI and the model alias registry.
 */
export interface ProviderInfo {
  /** Unique machine-readable ID. Used in logs, DB, and config. */
  readonly id: string;

  /** Human-readable display name for the admin UI. */
  readonly name: string;

  /** Whether this provider is available (enabled + has credentials). */
  readonly available: boolean;

  /** List of model IDs this provider supports. */
  readonly models: readonly ModelInfo[];
}

export interface ModelInfo {
  /** The model ID as the provider calls it (e.g. "gemini-2.0-flash-exp") */
  readonly id: string;

  /** Human-readable name for the admin UI */
  readonly name: string;

  /** Context window size in tokens, if known */
  readonly contextWindow?: number;

  /** Whether this model supports streaming */
  readonly supportsStreaming: boolean;

  /** Whether this model is available on the free tier */
  readonly isFree: boolean;
}

// ── The core adapter interface ─────────────────────────────────────────────

/**
 * ProviderAdapter — implement this to add a new provider.
 *
 * Every method receives a credential so the adapter is stateless.
 * The pool manager decides which credential to use; the adapter
 * just executes the request with whatever credential it's given.
 *
 * Stateless adapters = easily testable. Pass in a mock credential,
 * get a predictable result. No global state to reset between tests.
 */
export interface ProviderAdapter {
  /** The provider this adapter handles. Used for logging and routing. */
  readonly providerId: string;

  /**
   * Send a chat completion request and return the full response.
   * Use this for non-streaming requests.
   *
   * Must throw a ProviderError (never a raw Error) so the error
   * normalisation middleware can map it to the right HTTP status.
   */
  chat(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): Promise<NormalizedResponse>;

  /**
   * Send a streaming chat completion request.
   * Returns an async generator that yields chunks as they arrive.
   *
   * Each chunk is a partial response — the caller assembles them
   * into the SSE stream sent to the client.
   *
   * AsyncGenerator is the right primitive here: it's lazy (chunks
   * only flow when the consumer is ready), cancellable (calling
   * .return() cleans up the upstream connection), and composable.
   */
  stream(
    request: NormalizedRequest,
    credential: AccountCredential,
  ): AsyncGenerator<StreamChunk, void, unknown>;

  /**
   * List models available from this provider with this credential.
   * Called on startup and periodically by the health checker.
   */
  listModels(credential: AccountCredential): Promise<ModelInfo[]>;

  /**
   * Perform a lightweight health check — verify the credential
   * is valid and the provider is reachable.
   *
   * Returns true if healthy, false if the credential should be
   * temporarily removed from rotation. Does NOT throw.
   */
  healthCheck(credential: AccountCredential): Promise<HealthCheckResult>;
}

// ── Health check result ────────────────────────────────────────────────────

export type HealthCheckResult =
  | { healthy: true; latencyMs: number }
  | { healthy: false; reason: string; retryAfterMs?: number };

// ── Provider errors ────────────────────────────────────────────────────────

/**
 * All errors thrown by adapters must be ProviderError instances.
 * This gives the error normalisation layer structured information
 * to map to the correct HTTP status and OpenAI error format.
 *
 * MNC practice: Typed errors as values.
 * Raw `throw new Error("something went wrong")` gives you a string.
 * Typed errors give you machine-readable codes you can act on:
 *   - RATE_LIMITED → open the circuit breaker, try next credential
 *   - INVALID_API_KEY → mark credential as permanently invalid
 *   - CONTEXT_TOO_LONG → return 400 to client immediately
 *   - PROVIDER_DOWN → failover to next provider
 */
export class ProviderError extends Error {
  constructor(
    public readonly code: ProviderErrorCode,
    message: string,
    public readonly providerId: string,
    public readonly retryAfterMs?: number,
    public readonly originalError?: unknown,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export type ProviderErrorCode =
  | "RATE_LIMITED"          // 429 — back off and retry with another credential
  | "INVALID_API_KEY"       // 401 — credential is permanently bad
  | "INSUFFICIENT_QUOTA"    // 402/429 — free tier exhausted for this billing period
  | "CONTEXT_TOO_LONG"      // 400 — prompt exceeds model's context window
  | "MODEL_NOT_FOUND"       // 404 — requested model doesn't exist on this provider
  | "PROVIDER_DOWN"         // 5xx — provider is having an outage
  | "TIMEOUT"               // request took too long
  | "STREAM_INTERRUPTED"    // streaming connection dropped mid-response
  | "UNKNOWN";              // anything else — log and investigate

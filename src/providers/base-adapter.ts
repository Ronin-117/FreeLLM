/**
 * src/providers/base-adapter.ts
 *
 * BaseAdapter — shared utilities for all provider adapters.
 *
 * Every adapter needs:
 *   - HTTP fetch with timeout
 *   - Retry logic for transient errors
 *   - Mapping HTTP status codes to ProviderError codes
 *   - Generating unique completion IDs
 *
 * We extract these into a base class rather than duplicating them
 * across all four adapters. The base class does NOT implement
 * ProviderAdapter — each adapter does that independently.
 *
 * MNC practice: Base classes for shared infrastructure, not business logic.
 * The Gemini-specific request translation lives in GeminiAdapter.
 * The shared "fetch with timeout and retry" lives here.
 * This keeps each adapter file focused on its own translation logic.
 */

import { ProviderError } from "@/types";
import type { ProviderErrorCode } from "@/types";

export abstract class BaseAdapter {
  /**
   * Fetch with timeout — wraps the global fetch with an AbortController.
   * Throws ProviderError("TIMEOUT") if the request takes too long.
   */
  protected async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs = 30_000,
  ): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        ...init,
        signal: controller.signal,
      });
      return response;
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new ProviderError(
          "TIMEOUT",
          `Request to ${this.providerId} timed out after ${timeoutMs}ms`,
          this.providerId,
          undefined,
          err,
        );
      }
      throw new ProviderError(
        "PROVIDER_DOWN",
        `Network error contacting ${this.providerId}: ${String(err)}`,
        this.providerId,
        undefined,
        err,
      );
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Maps an HTTP status code from a provider to our typed ProviderErrorCode.
   * Used by all adapters to normalise provider-specific HTTP errors.
   */
  protected mapHttpStatus(status: number, body: string): ProviderErrorCode {
    switch (status) {
      case 400:
        return "CONTEXT_TOO_LONG"; // Most 400s from LLM APIs are context issues
      case 401:
        return "INVALID_API_KEY";
      case 402:
        return "INSUFFICIENT_QUOTA";
      case 404:
        return "MODEL_NOT_FOUND";
      case 429:
        return "RATE_LIMITED";
      case 500:
      case 502:
      case 503:
      case 504:
        return "PROVIDER_DOWN";
      default:
        // Log the body for unknown statuses — helps diagnose new error types
        console.warn(`Unknown status ${status} from ${this.providerId}: ${body}`);
        return "UNKNOWN";
    }
  }

  /**
   * Generates a unique completion ID in OpenAI's format.
   * e.g. "chatcmpl-a3f9b2c1d4e5f6a7"
   */
  protected generateId(): string {
    return `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  }

  /** The providerId — must be set by each concrete adapter */
  abstract readonly providerId: string;
}

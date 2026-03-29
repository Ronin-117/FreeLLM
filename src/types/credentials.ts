/**
 * src/types/credentials.ts
 *
 * Credential and pool types — the multi-account system.
 *
 * This is the core innovation of the gateway: instead of one API key
 * per provider, each provider has a POOL of credentials. The pool
 * manager picks the best one for each request, automatically skipping
 * rate-limited or invalid keys.
 *
 * Think of it like a connection pool in a database:
 *   - You don't open a new DB connection for every query
 *   - You maintain a pool and borrow from it
 *   - If a connection is bad, you remove it and use another
 *
 * Same concept here, but for API credentials.
 *
 * Circuit breaker states:
 * ─────────────────────────
 *
 *   [CLOSED] ──→ N failures ──→ [OPEN] ──→ reset timeout ──→ [HALF_OPEN]
 *      ↑                                                           │
 *      └──────────── probe succeeds ───────────────────────────────┘
 *                                              │
 *                              probe fails ────→ back to [OPEN]
 *
 *   CLOSED   = normal operation, requests flow through
 *   OPEN     = credential is skipped entirely
 *   HALF_OPEN = one probe request allowed through to test recovery
 */

// ── Credential identity ────────────────────────────────────────────────────

/**
 * A single API key (or key pair) for a specific provider account.
 * Multiple credentials per provider = multiple free-tier accounts.
 */
export interface AccountCredential {
  /** Unique ID for this credential (UUID, stored in DB) */
  readonly id: string;

  /** Which provider this credential belongs to */
  readonly providerId: string;

  /** Human label set by the user in the admin UI */
  readonly label: string;

  /** The actual API key(s). Structure varies by provider. */
  readonly keys: CredentialKeys;

  /** Current circuit breaker state */
  readonly circuitState: CircuitState;

  /** When this credential was added */
  readonly createdAt: Date;

  /** Whether the user has manually disabled this credential */
  readonly enabled: boolean;
}

/**
 * Provider-specific key structures.
 * Using a discriminated union means TypeScript tells you exactly
 * which fields are available for each provider — no guessing.
 *
 * Discriminated union = a union where one field (kind) narrows the type:
 *   if (keys.kind === "gemini") → TypeScript knows keys.apiKey exists
 *   if (keys.kind === "ollama") → TypeScript knows keys.baseUrl exists
 */
export type CredentialKeys =
  | { kind: "gemini"; apiKey: string }
  | { kind: "openrouter"; apiKey: string }
  | { kind: "grok"; apiKey: string }
  | { kind: "ollama"; baseUrl: string; apiKey?: string }
  | { kind: "generic"; apiKey: string; baseUrl?: string };

// ── Circuit breaker ────────────────────────────────────────────────────────

export type CircuitState =
  | { status: "closed" }
  | { status: "open"; openedAt: Date; resetAt: Date; reason: string }
  | { status: "half-open"; probeAllowedAt: Date };

// ── Pool-level types ───────────────────────────────────────────────────────

/**
 * A provider's full credential pool — everything the pool manager
 * needs to make routing decisions.
 */
export interface CredentialPool {
  readonly providerId: string;
  readonly credentials: AccountCredential[];

  /** Usage stats per credential (loaded from DB, refreshed periodically) */
  readonly stats: Map<string, CredentialStats>;
}

/**
 * Live runtime stats for a single credential.
 * These are kept in memory and periodically flushed to the DB.
 *
 * Keeping them in memory avoids a DB read on every request — critical
 * for a high-throughput proxy where latency matters.
 */
export interface CredentialStats {
  credentialId: string;

  /** Requests currently in flight */
  activeRequests: number;

  /** Total requests served since process start */
  totalRequests: number;

  /** Total requests that resulted in errors */
  totalErrors: number;

  /** Consecutive failures (used by circuit breaker) */
  consecutiveFailures: number;

  /** Tokens consumed in the current quota window */
  tokensThisWindow: number;

  /** Rolling average of response latency in ms */
  avgLatencyMs: number;

  /** Timestamp of the last successful request */
  lastSuccessAt: Date | null;

  /** Timestamp of the last failure */
  lastFailureAt: Date | null;
}

// ── Pool manager interface ─────────────────────────────────────────────────

/**
 * PoolManager — the component that owns all credential pools.
 *
 * The router calls acquire() to get a credential, uses it,
 * then calls release() to update stats. This borrow/return
 * pattern is the same as database connection pools.
 */
export interface PoolManager {
  /**
   * Get a healthy credential for the given provider.
   * Applies circuit breaker filtering before returning.
   *
   * @throws RoutingError if no healthy credential is available
   */
  acquire(providerId: string): Promise<AccountCredential>;

  /**
   * Report the result of a request back to the pool.
   * Updates stats and potentially opens/closes the circuit breaker.
   */
  release(credentialId: string, result: RequestResult): Promise<void>;

  /**
   * Get live stats for a credential — used by the admin UI dashboard.
   */
  getStats(credentialId: string): CredentialStats | undefined;

  /**
   * Add a new credential to a provider's pool at runtime.
   * Called by the admin API when the user adds a new key.
   */
  addCredential(credential: AccountCredential): Promise<void>;

  /**
   * Remove a credential from the pool.
   * Called when the user deletes a key in the admin UI.
   */
  removeCredential(credentialId: string): Promise<void>;
}

export type RequestResult =
  | { success: true; latencyMs: number; tokensUsed?: number }
  | { success: false; error: string; shouldTrip: boolean };

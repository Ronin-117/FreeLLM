/**
 * src/pool/circuit-breaker.ts
 *
 * Circuit breaker — the resilience pattern that makes the gateway
 * production-grade.
 *
 * Three states:
 *  CLOSED    → Normal. Requests flow through. Failures are counted.
 *  OPEN      → Tripped. All requests immediately rejected.
 *              After `resetMs`, transitions to HALF_OPEN.
 *  HALF_OPEN → Recovery probe. ONE request allowed through.
 *              Success → CLOSED. Failure → OPEN (reset timer restarts).
 *
 * MNC practice: Fail fast, recover automatically.
 * Trip the breaker immediately and try the next credential.
 * Netflix Hystrix, Resilience4j, AWS SDK all use this pattern.
 */

export type BreakerState =
  | { status: "closed"; failures: number }
  | { status: "open"; openedAt: number; resetAt: number; reason: string }
  | { status: "half-open" };

export interface CircuitBreakerConfig {
  /** Number of consecutive failures before tripping. Default: 5 */
  threshold: number;
  /** Milliseconds before trying again after tripping. Default: 30_000 */
  resetMs: number;
}

const DEFAULT_CONFIG: CircuitBreakerConfig = {
  threshold: 5,
  resetMs: 30_000,
};

export class CircuitBreaker {
  private state: BreakerState = { status: "closed", failures: 0 };

  constructor(
    public readonly credentialId: string,
    private readonly config: CircuitBreakerConfig = DEFAULT_CONFIG,
  ) {}

  // ── State queries ────────────────────────────────────────────────────────

  get status(): BreakerState["status"] {
    this.maybeTransitionToHalfOpen();
    return this.state.status;
  }

  isAllowed(): boolean {
    this.maybeTransitionToHalfOpen();
    switch (this.state.status) {
      case "closed":
        return true;
      case "open":
        return false;
      case "half-open":
        return true;
    }
  }

  // ── State transitions ────────────────────────────────────────────────────

  /**
   * Call after a successful request.
   * CLOSED    → reset failure counter (stay closed)
   * HALF_OPEN → close the breaker (recovery confirmed)
   * OPEN      → should not happen, but close gracefully
   */
  recordSuccess(): void {
    // Always run the lazy transition first so we operate on current state
    this.maybeTransitionToHalfOpen();

    if (this.state.status === "closed" || this.state.status === "half-open") {
      this.state = { status: "closed", failures: 0 };
    }
  }

  /**
   * Call after a failed request.
   * CLOSED    → increment counter; trip if threshold reached
   * HALF_OPEN → probe failed — re-open
   * OPEN      → update reason (already open)
   *
   * @param shouldTrip  false for client errors (CONTEXT_TOO_LONG etc.)
   *                    that are the caller's fault, not the credential's.
   */
  recordFailure(reason: string, shouldTrip = true): void {
    if (!shouldTrip) return;

    // Always run the lazy transition first so we operate on current state
    this.maybeTransitionToHalfOpen();

    const now = Date.now();

    switch (this.state.status) {
      case "closed": {
        const failures = this.state.failures + 1;
        if (failures >= this.config.threshold) {
          this.state = {
            status: "open",
            openedAt: now,
            resetAt: now + this.config.resetMs,
            reason,
          };
        } else {
          this.state = { status: "closed", failures };
        }
        break;
      }
      case "half-open": {
        // Probe failed — re-open with fresh reset timer
        this.state = {
          status: "open",
          openedAt: now,
          resetAt: now + this.config.resetMs,
          reason: `Half-open probe failed: ${reason}`,
        };
        break;
      }
      case "open":
        // Already open — just update reason
        this.state = { ...this.state, reason };
        break;
    }
  }

  /** Manually reset — used when admin re-enables a credential. */
  reset(): void {
    this.state = { status: "closed", failures: 0 };
  }

  /** Export current state for persistence / admin UI display. */
  getState(): Readonly<BreakerState> {
    this.maybeTransitionToHalfOpen();
    return this.state;
  }

  /** Consecutive failure count (meaningful in CLOSED state only). */
  get failureCount(): number {
    return this.state.status === "closed" ? this.state.failures : 0;
  }

  // ── Private ──────────────────────────────────────────────────────────────

  /**
   * Lazy OPEN → HALF_OPEN transition.
   * Called on every state query — no background timer needed.
   */
  private maybeTransitionToHalfOpen(): void {
    if (this.state.status === "open" && Date.now() >= this.state.resetAt) {
      this.state = { status: "half-open" };
    }
  }
}

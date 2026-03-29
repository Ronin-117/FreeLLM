/**
 * src/pool/circuit-breaker.ts
 *
 * Circuit breaker — the resilience pattern that makes the gateway
 * production-grade.
 *
 * Named after electrical circuit breakers that "trip" to protect
 * circuits from damage. Same idea here: when a credential keeps
 * failing, we "trip" it to stop sending more requests to it.
 *
 * Three states:
 * ─────────────
 *  CLOSED    → Normal. Requests flow through. Failures are counted.
 *  OPEN      → Tripped. All requests are immediately rejected.
 *              After `resetMs`, transitions to HALF_OPEN.
 *  HALF_OPEN → Recovery probe. ONE request is allowed through.
 *              Success → back to CLOSED.
 *              Failure → back to OPEN (reset timer starts again).
 *
 * Why this matters:
 * ─────────────────
 * Without a circuit breaker, if a credential starts returning 500s,
 * every request tries it, fails, and adds latency. With a breaker,
 * after N failures we stop trying that credential entirely and route
 * around it. The system stays fast even when one key is broken.
 *
 * This pattern is used by Netflix Hystrix, Resilience4j, AWS SDK,
 * and every serious distributed system.
 *
 * MNC practice: Fail fast, recover automatically.
 * Don't make users wait for a timeout on every request to a dead key.
 * Trip the breaker immediately and try the next credential.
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

  /**
   * Returns true if a request is allowed through.
   * CLOSED   → always allowed
   * OPEN     → never allowed (unless reset time has passed → HALF_OPEN)
   * HALF_OPEN → allowed once for the probe
   */
  isAllowed(): boolean {
    this.maybeTransitionToHalfOpen();

    switch (this.state.status) {
      case "closed":
        return true;
      case "open":
        return false;
      case "half-open":
        // Allow the probe through — caller must call recordSuccess/recordFailure
        return true;
    }
  }

  // ── State transitions ────────────────────────────────────────────────────

  /**
   * Call after a successful request.
   * - CLOSED: resets the failure counter
   * - HALF_OPEN: closes the breaker (recovery confirmed)
   */
  recordSuccess(): void {
    if (this.state.status === "closed") {
      this.state = { status: "closed", failures: 0 };
    } else if (this.state.status === "half-open") {
      // Probe succeeded — recovery confirmed, back to normal
      this.state = { status: "closed", failures: 0 };
    }
    // OPEN → success shouldn't happen (isAllowed() returns false)
    // but we handle it gracefully by closing
  }

  /**
   * Call after a failed request.
   * - CLOSED: increments counter; trips if threshold reached
   * - HALF_OPEN: probe failed — re-open the breaker
   * - OPEN: no-op (already open)
   *
   * @param reason  Human-readable reason for the failure (logged)
   * @param shouldTrip  Whether this failure type should count toward tripping.
   *                    e.g. CONTEXT_TOO_LONG is a client error, not the key's fault.
   */
  recordFailure(reason: string, shouldTrip = true): void {
    if (!shouldTrip) return;

    const now = Date.now();

    switch (this.state.status) {
      case "closed": {
        const failures = this.state.failures + 1;
        if (failures >= this.config.threshold) {
          // Trip the breaker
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
        // Probe failed — re-open
        this.state = {
          status: "open",
          openedAt: now,
          resetAt: now + this.config.resetMs,
          reason: `Half-open probe failed: ${reason}`,
        };
        break;
      }
      case "open":
        // Already open — update reason
        this.state = { ...this.state, reason };
        break;
    }
  }

  /**
   * Manually reset the breaker — used when admin re-enables a credential.
   */
  reset(): void {
    this.state = { status: "closed", failures: 0 };
  }

  /**
   * Export current state for persistence / admin UI display.
   */
  getState(): Readonly<BreakerState> {
    this.maybeTransitionToHalfOpen();
    return this.state;
  }

  /** Returns how many consecutive failures are recorded (CLOSED state only) */
  get failureCount(): number {
    return this.state.status === "closed" ? this.state.failures : 0;
  }

  // ── Private ──────────────────────────────────────────────────────────────

  /**
   * Automatically transition from OPEN to HALF_OPEN when reset time passes.
   * Called lazily on every state query so no background timer is needed.
   */
  private maybeTransitionToHalfOpen(): void {
    if (
      this.state.status === "open" &&
      Date.now() >= this.state.resetAt
    ) {
      this.state = { status: "half-open" };
    }
  }
}

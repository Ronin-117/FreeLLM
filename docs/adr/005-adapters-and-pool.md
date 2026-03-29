# ADR-005: Provider adapter design and credential pool architecture

**Status:** Accepted
**Date:** 2025-01-01
**Author:** @you

---

## Context

Sprint 3 implements the actual provider adapters and the credential pool manager
that routes requests across multiple free-tier accounts.

## Decisions

### 1. BaseAdapter for shared HTTP infrastructure

All four adapters share the same needs: fetch with timeout, HTTP error mapping,
and completion ID generation. We extract these into `BaseAdapter` rather than
duplicating them across files.

BaseAdapter does NOT implement ProviderAdapter. It only provides utilities.
Each concrete adapter implements ProviderAdapter independently. This avoids
the inheritance-for-reuse antipattern — we inherit for utility, not for contract.

### 2. Adapters are stateless singletons

Each adapter file exports a singleton (`export const geminiAdapter = new GeminiAdapter()`).
Adapters carry no per-request state — they receive credentials as method parameters.

Consequence: the same adapter instance serves all requests, no matter how many
concurrent credentials are in use. No instantiation overhead per request.

### 3. Circuit breaker is lazy-state-transition

The circuit breaker does NOT use a background timer to transition OPEN → HALF_OPEN.
Instead, it checks elapsed time on every `isAllowed()` / `status` call (lazy evaluation).

Why:
- No background timers = no timer cleanup needed, no memory leaks
- Simpler to reason about — state is computed, not mutated asynchronously
- Tests can control time without mocking timers (just wait the real ms)

Trade-off: A tiny amount of computation on every state check. Negligible at our scale.

### 4. acquire/release with always-release guarantee

The chat route handler calls `pool.acquire()` before dispatch and `pool.release()`
in a finally block (implicitly, via try/catch that re-throws). This guarantees:
- Active request counters are always decremented
- Circuit breakers always receive success/failure feedback
- Stats are never permanently stale from leaked borrows

This is the same guarantee a database connection pool provides via try-finally.

### 5. Non-tripping failures

`pool.release()` accepts a `shouldTrip` field. Client errors (CONTEXT_TOO_LONG,
MODEL_NOT_FOUND) set shouldTrip=false. These are not the credential's fault —
tripping the circuit for client mistakes would cause false positives.

Only genuine credential problems (RATE_LIMITED, INVALID_API_KEY, PROVIDER_DOWN)
trip the breaker.

### 6. Stats are in-memory, flushed async

Runtime stats (activeRequests, tokensThisWindow, avgLatencyMs) live in a Map.
No DB write on every request. Sprint 4 adds a periodic flush to SQLite.

This is the standard pattern for high-throughput metrics:
  - Prometheus: in-memory counters, scraped periodically
  - Datadog: in-memory buffer, flushed every 10s
  - Our gateway: in-memory stats, flushed to SQLite every 60s (Sprint 4)

## Consequences

- Each adapter is ~150 lines, entirely self-contained
- Adding a new provider = one new adapter file + one line in registry.ts
- Circuit breaker has 100% test coverage via exhaustive state machine tests
- No timer cleanup needed anywhere — circuit breaker is fully lazy
- Stats are eventually consistent (not perfectly real-time) — acceptable for routing

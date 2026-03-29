# ADR-003: Domain type design — interfaces first, discriminated unions, typed errors

**Status:** Accepted
**Date:** 2025-01-01
**Author:** @you

---

## Context

Sprint 1 establishes the type system that the entire gateway is built on.
Every subsequent sprint implements these interfaces. The decisions made here
affect every other file in the codebase.

## Decisions

### 1. Interfaces before implementations

We wrote `ProviderAdapter`, `RoutingStrategy`, and `PoolManager` as interfaces
before writing any concrete class. This forced us to think about *what* each
component does (its contract) before *how* it does it (its implementation).

Consequence: every subsequent sprint implements a known interface. There is never
ambiguity about what a new provider adapter needs to do — the interface specifies it.

### 2. Discriminated unions for CredentialKeys

Provider credentials have different shapes:
- Gemini needs an `apiKey`
- Ollama needs a `baseUrl` and optional `apiKey`
- Future providers might need a key pair or OAuth token

We use a discriminated union with a `kind` field:

```typescript
type CredentialKeys =
  | { kind: "gemini"; apiKey: string }
  | { kind: "ollama"; baseUrl: string; apiKey?: string }
```

This means TypeScript narrows the type automatically on `if (keys.kind === "gemini")`.
No casts, no runtime errors from accessing fields that don't exist.

Alternative rejected: a flat object with optional fields (`apiKey?: string`, `baseUrl?: string`).
This makes it impossible for TypeScript to tell you that Gemini requires `apiKey` while
Ollama requires `baseUrl`. The discriminated union catches misconfiguration at compile time.

### 3. Typed error classes over raw Error

`ProviderError` and `RoutingError` are classes with structured `code` fields.
The error handling middleware reads `error.code` to decide:
- `RATE_LIMITED` → try next credential (circuit breaker logic)
- `INVALID_API_KEY` → mark credential as permanently invalid
- `CONTEXT_TOO_LONG` → return 400 to client (user error, not our fault)
- `PROVIDER_DOWN` → failover to next provider

Raw `Error` with a string message cannot be acted on programmatically.
Typed errors with machine-readable codes can.

### 4. OpenAI schema as the internal format

We mirror the OpenAI API schema (ChatCompletion, ChatMessage, StreamChunk)
as our internal normalized format. Adapters translate TO this format.

Alternative: define our own internal schema and translate to OpenAI for the response.
Rejected because: OpenAI's schema is already the target output, and most providers
are designed to mimic it. The translation work is minimal and the benefit (one fewer
schema translation step) is meaningful.

### 5. PoolManager as an interface

The PoolManager interface allows the pool implementation to be swapped
(e.g. a test double that returns predictable credentials in tests) without
changing any code that depends on it. Concrete tests use real implementations;
unit tests use minimal stubs implementing the interface.

## Consequences

- Every new provider adapter is bounded: implement `ProviderAdapter`, done
- Every new routing strategy is bounded: implement `RoutingStrategy`, done
- Type errors catch many integration bugs before runtime
- The test suite can use lightweight stubs for any interface
- New engineers can understand the system from the interfaces alone

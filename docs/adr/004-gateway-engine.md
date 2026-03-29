# ADR-004: Gateway engine design — middleware chain, SSE streaming, thin routes

**Status:** Accepted
**Date:** 2025-01-01
**Author:** @you

---

## Context

Sprint 2 implements the HTTP gateway layer. Key decisions:
- How to structure middleware
- How to handle streaming responses
- How to keep route handlers thin

## Decisions

### 1. Middleware execution order is load-bearing

The order is: requestId → logger → auth → validate → handler.

Each layer depends on the previous:
- Logger needs requestId to correlate logs
- Auth needs to run before validate (no point parsing body of unauthenticated requests)
- Validate needs to run before handler (handler always receives typed data)

Changing this order breaks correctness. It is documented here so future
contributors understand why the order is not arbitrary.

### 2. Typed Hono context (AppEnv)

Hono's generic `Context<AppEnv>` types the `c.get()`/`c.set()` calls.
Without this, `c.get("requestId")` returns `unknown` — defeating TypeScript.

The `AppEnv.Variables` type is the contract between middleware layers:
requestId middleware sets it, downstream middleware reads it. TypeScript
enforces that you cannot read a variable that middleware hasn't set.

### 3. SSE streaming via Hono's streamText()

`streamText()` sets the correct headers (`Content-Type: text/event-stream`,
`Cache-Control: no-cache`) and keeps the connection open. We write
`data: <json>\n\n` chunks and terminate with `data: [DONE]\n\n`.

This exactly mirrors the OpenAI API wire format. Clients already know
how to handle it — zero client-side changes needed.

Error handling during streaming: once headers are sent (status 200,
Content-Type set), we cannot change the status code. Instead, we write
an in-band error event and close the stream. Clients should handle this.

### 4. Route handlers receive pre-validated typed data

The `validateChatRequest` middleware stores the parsed, typed
`NormalizedRequest` in context via `c.set("validatedRequest", ...)`.
The route handler reads it with `c.get("validatedRequest")`.

The handler never calls `c.req.json()` itself — it always receives
a value that is guaranteed valid by the time it runs.
This is the boundary validation principle applied to the HTTP layer.

### 5. Two-phase routing: filter then select

The `RoutingEngine` separates concerns:
1. It filters credentials (health, circuit state, enabled flag)
2. It delegates selection to a `RoutingStrategy`

Strategies receive only healthy candidates — they never see unhealthy
ones and never need to check health themselves. This keeps strategies
simple (pure selection logic) and the engine responsible for safety.

## Consequences

- Adding a new route is one file in `src/gateway/routes/` — middleware is automatic
- Adding a new routing strategy is one file implementing `RoutingStrategy`
- Integration tests cover the full middleware chain without mocking
- Route handlers are 20-40 lines each — easy to read and audit

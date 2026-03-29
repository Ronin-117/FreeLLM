# ADR-006: Data layer design — event sourcing, CQRS, and migration discipline

**Status:** Accepted
**Date:** 2025-01-01
**Author:** @you

---

## Context

Sprint 4 adds the database layer. Three key decisions:
- How to model usage data
- How to make dashboard queries fast
- How to manage schema changes safely

## Decisions

### 1. Append-only usage_events (event sourcing)

`usage_events` is append-only. We never UPDATE or DELETE rows.
Every request produces one INSERT.

Benefits:
- Full audit trail: every request, ever, is queryable
- Idempotent recovery: if quota_windows is corrupted, rebuild from events
- No write races: concurrent INSERTs never conflict (no shared rows to UPDATE)
- Time-travel: "what was usage on day X?" is a simple WHERE clause

This is the same model used by Stripe (immutable charge events), AWS CloudTrail
(append-only audit log), and every serious billing system.

### 2. quota_windows as a pre-aggregated read model (CQRS)

CQRS = Command Query Responsibility Segregation.

Write side (commands): `usage_events` — normalised, granular, append-only.
Read side (queries): `quota_windows` — denormalised, aggregated, fast.

The admin dashboard needs "total tokens this month" on every page load.
Without `quota_windows`, that's a COUNT/SUM scan of potentially millions of rows.
With `quota_windows`, it's a single-row lookup.

`quota_windows` is updated on every INSERT to `usage_events` via an upsert.
If it ever drifts, it can be rebuilt from `usage_events`.

### 3. WAL mode + synchronous = NORMAL

SQLite's default journal mode (DELETE) locks the entire DB for writes.
WAL (Write-Ahead Logging) allows concurrent reads during writes.

`synchronous = NORMAL` reduces fsync frequency from "every write" to
"every checkpoint" — safe for our use case where losing a few usage
events in a power failure is acceptable. Never use `synchronous = OFF`
(risk of DB corruption on crash).

### 4. Migrations are versioned SQL files

Migration files in `src/db/migrations/` are:
- Committed to git alongside source code
- Applied automatically on startup
- Never edited after commit

To change the schema:
1. Edit `src/db/schema.ts`
2. Run `bun run db:generate` — creates a new numbered SQL file
3. Commit both the schema change and the migration file
4. Next startup automatically applies the migration

This is the Flyway/Liquibase approach, used by every serious backend team.

### 5. In-memory stats, periodic flush

Runtime stats (activeRequests, avgLatencyMs) live in the pool manager's Map.
The `StatsFlushJob` writes circuit breaker state to the DB every 60 seconds.

On graceful shutdown, a final flush runs before the process exits.
On crash (no SIGTERM), up to 60 seconds of circuit breaker state is lost.
On the next startup, circuit breakers start in CLOSED state — acceptable.

The more important durability guarantee is in `usage_events`:
every request is written to the DB immediately, not batched.
Losing 60 seconds of circuit breaker state is fine.
Losing usage events would affect billing accuracy — unacceptable.

## Consequences

- Admin dashboard queries are O(1) — single row lookup in quota_windows
- Full audit trail in usage_events enables retroactive analysis
- Schema changes are version-controlled and repeatable
- No ORM magic — Drizzle generates readable SQL, migrations are plain SQL

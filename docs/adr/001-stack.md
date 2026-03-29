# ADR-001: Technology stack selection

**Status:** Accepted
**Date:** 2025-01-01
**Author:** @you

---

## Context

We are building a self-hosted LLM gateway — a reverse proxy that exposes a single
OpenAI-compatible endpoint while routing requests across multiple free-tier LLM provider
accounts. The primary constraints are:

- **Lightweight**: must run on a Raspberry Pi or cheap VPS (512 MB RAM)
- **Easy to install**: single binary or `docker run` — zero runtime dependencies for the user
- **Production-grade**: circuit breakers, structured logs, schema migrations, proper error handling
- **Maintainable for 5+ years**: tech stack must be well-supported, widely hired, and stable

## Decision

| Layer | Choice | Rejected alternatives |
|---|---|---|
| Runtime | **Bun** | Node 22 LTS, Deno |
| Language | **TypeScript 5 (strict)** | JavaScript, Go, Python |
| HTTP framework | **Hono** | Express, Fastify, ElysiaJS |
| Validation | **Zod** | Joi, Yup, Valibot |
| ORM | **Drizzle** | Prisma, Kysely, raw SQL |
| Database | **SQLite (via better-sqlite3)** | PostgreSQL, PlanetScale |
| Linter/formatter | **Biome** | ESLint + Prettier |
| Admin UI | **React + Vite + shadcn/ui** | Vue, SvelteKit, plain HTML |

## Rationale

### Bun over Node
Bun starts in ~5 ms vs Node's ~50 ms, handles TypeScript natively (no ts-node or
tsx needed), and `bun build --compile` produces a single self-contained executable.
The fallback is Node 22 LTS — both runtimes run identical TypeScript so switching
costs zero code changes.

### Hono over Express
Express was designed in 2010 for callbacks; it has no first-class streaming support,
which is critical for SSE (Server-Sent Events) that all LLM providers use for token
streaming. Hono's streamText helper handles SSE natively, its middleware is purely
functional (typed Context), and it runs identically on Bun, Node, Cloudflare Workers,
and Deno — maximising future deployment flexibility.

### Drizzle over Prisma
Prisma requires a separate binary (the query engine) which breaks `bun build --compile`.
Drizzle is pure TypeScript — the schema is code, migrations are SQL files, and there
is zero overhead at runtime. Type safety is equivalent.

### SQLite over PostgreSQL
Users self-host this tool. Requiring PostgreSQL raises the installation bar dramatically.
SQLite is embedded, zero-configuration, and handles our expected write volume (usage
events, config changes) comfortably at hundreds of writes per second. Drizzle's dialect
abstraction means migrating to PostgreSQL later requires changing one import.

### Biome over ESLint + Prettier
Biome replaces both tools with a single binary written in Rust. It is 10-50x faster,
has zero config conflicts (ESLint and Prettier frequently disagree), and reduces
devDependencies from ~15 packages to 1.

## Consequences

- **Positive**: Minimal install surface, fast CI, single executable distribution
- **Negative**: Bun is newer than Node — some edge cases may surface; we document
  and fall back to Node 22 if needed
- **Neutral**: Team must learn Drizzle if familiar with Prisma (1 day ramp-up)

## Review

This ADR should be revisited if:
- Bun drops below Node's ecosystem compatibility significantly
- SQLite becomes a write bottleneck (>1000 concurrent users per second)
- The project needs multi-node horizontal scaling (then: PostgreSQL + Redis)

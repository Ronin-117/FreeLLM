# LLM Gateway

A self-hosted, OpenAI-compatible gateway that unifies all your free LLM APIs behind
a single endpoint — with multi-account credential pooling, automatic failover, and
a built-in admin dashboard.

```bash
curl http://localhost:8080/v1/chat/completions \
  -H "Authorization: Bearer your-gateway-key" \
  -H "Content-Type: application/json" \
  -d '{"model": "gemini-flash", "messages": [{"role": "user", "content": "Hello"}]}'
```

## Features

- **Single OpenAI-compatible endpoint** — works with LangChain, Continue.dev, Open WebUI, any SDK
- **Multi-provider** — Gemini, OpenRouter, Grok, Ollama, and more via plugins
- **Multi-account pooling** — add multiple free-tier API keys per provider; gateway distributes load
- **Automatic failover** — circuit breaker per account; a bad key never blocks the others
- **Streaming** — full SSE streaming support
- **Admin dashboard** — manage providers, view usage, test endpoints live
- **Lightweight** — single binary, SQLite embedded, zero external dependencies

## Supported providers

| Provider     | Free tier          | Notable models                      |
|--------------|--------------------|-------------------------------------|
| Google Gemini | Yes — generous    | gemini-2.0-flash, gemini-1.5-pro   |
| OpenRouter   | Yes — daily credits | 50+ models                         |
| Grok (xAI)  | Yes — limited      | grok-beta                           |
| Ollama       | Local only         | any locally installed model         |

## Installation

### Option 1 — One-liner (Linux / macOS)
```bash
curl -fsSL https://raw.githubusercontent.com/your-org/llm-gateway/main/install.sh | sh
```

### Option 2 — Docker
```bash
docker run -d \
  -p 8080:8080 \
  -v ./data:/data \
  -e GATEWAY_API_KEY=your-secret-key \
  -e GEMINI_API_KEYS=key1,key2,key3 \
  ghcr.io/your-org/llm-gateway:latest
```

### Option 3 — From source
```bash
git clone https://github.com/your-org/llm-gateway.git
cd llm-gateway
bun install
cp .env.example .env    # fill in your keys
bun run dev             # starts on http://localhost:8080
```

## Quick start after install

1. Open `.env` and set `GATEWAY_API_KEY` to a secret string you choose
2. Add at least one provider key (e.g. `GEMINI_API_KEYS=your-gemini-key`)
3. Run `bun run dev`
4. Test it: `curl http://localhost:8080/health`
5. Open the admin UI: `http://localhost:8080/admin`

## Configuration

All options are documented in `.env.example`. Every variable can also be
managed live via the admin dashboard without restarting the server.

## Architecture decisions

See [`docs/adr/`](docs/adr/) for Architecture Decision Records — short documents
that explain every major technical decision made in this project, and why alternatives
were rejected. Reading these is the fastest way to understand the codebase.

- [ADR-001 — Technology stack](docs/adr/001-stack.md)
- [ADR-002 — Routing architecture](docs/adr/002-routing.md)

## Project structure

```
src/
  index.ts              — entrypoint, wires everything together
  config/               — env loading + validation (Zod)
  gateway/              — Hono HTTP server, middleware, routes
  router/               — routing engine + strategies
  providers/            — one adapter per LLM provider
  pool/                 — credential pool manager + circuit breaker
  db/                   — Drizzle ORM schema + migrations
  quota/                — usage ledger
  admin/                — admin REST API
  observability/        — structured logger

tests/
  unit/                 — pure function tests (fast)
  integration/          — full HTTP path tests

docs/adr/               — Architecture Decision Records
packages/ui/            — React admin dashboard (Vite)
```

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the development workflow,
commit format, branch strategy, and PR checklist.

## License

MIT

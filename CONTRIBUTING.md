# Contributing to LLM Gateway

Thank you for contributing. This document defines the development workflow
so every engineer works the same way — whether it's your first day or your hundredth commit.

---

## Prerequisites

| Tool | Version | Install |
|------|---------|---------|
| Bun  | >= 1.1  | https://bun.sh |
| Git  | >= 2.40 | system package manager |

## Local setup

```bash
git clone https://github.com/your-org/llm-gateway.git
cd llm-gateway

bun install           # install all dependencies
cp .env.example .env  # copy config template
# edit .env — set GATEWAY_API_KEY at minimum

bun run dev           # start gateway with hot reload
```

The gateway is now running at `http://localhost:8080`.
Admin UI at `http://localhost:8080/admin`.

---

## Branch strategy (GitHub Flow)

```
main                           ← always deployable, protected branch
 ├── feat/add-gemini-adapter   ← new features
 ├── fix/circuit-breaker-reset ← bug fixes
 ├── chore/bump-hono           ← maintenance / deps
 └── docs/update-adr-002       ← documentation
```

Rules:
- Always branch off `main`
- Open a PR back to `main` when ready
- Squash-merge only — one clean commit per PR in `main`'s history
- Delete the branch after merge

---

## Commit message format (Conventional Commits)

Every commit must follow this format. The pre-commit hook enforces it automatically.

```
<type>(<optional scope>): <short description, max 100 chars>

[optional body — explain WHY, not WHAT the code does]

[optional footer]
Closes #123
BREAKING CHANGE: renamed X to Y
```

### Allowed types

| Type       | When to use |
|------------|-------------|
| `feat`     | New feature or capability |
| `fix`      | Bug fix |
| `chore`    | Maintenance, dependency bumps, build changes |
| `docs`     | Documentation only (ADRs, README, comments) |
| `refactor` | Code restructure with no behaviour change |
| `test`     | Add or update tests |
| `perf`     | Performance improvement |
| `ci`       | CI/CD pipeline changes |
| `style`    | Formatting only (handled by Biome, rare) |
| `revert`   | Revert a previous commit |

### Good examples

```
feat(router): add least-load routing strategy
fix(pool): prevent circuit breaker double-open race condition
chore(deps): bump hono from 4.5.0 to 4.6.0
docs(adr): add ADR-003 for streaming pipeline architecture
test(gemini): add adapter unit tests for error normalisation
refactor(config): extract provider seed logic into separate module
```

### Why this matters

Conventional commits enable:
- Automated `CHANGELOG.md` generation on release
- Semantic versioning (feat → minor bump, fix → patch bump, BREAKING CHANGE → major)
- Readable git history that acts as living documentation

---

## Code style

Formatting and linting are handled by **Biome** — one tool, zero config conflicts.

```bash
bun run check      # lint + format check (what CI runs)
bun run format     # auto-fix formatting
bun run lint       # lint only
bun run typecheck  # TypeScript strict check
```

Your editor will auto-format on save if you install the Biome VSCode extension
(listed in `.vscode/extensions.json`).

### Key conventions

- **No `any`** — use `unknown` and narrow it, or model the type properly
- **No non-null assertions (`!`)** — handle the null case explicitly
- **No `process.env` outside `src/config/loader.ts`** — all config flows through the typed `Config` object
- **No `console.log`** — use the structured `logger` passed via dependency injection
- **Errors are values** — use `Result<T, E>` or typed error returns for expected failures; only throw for truly unexpected conditions

---

## Testing

```bash
bun test                  # run all tests once
bun test --watch          # watch mode (re-runs on file save)
bun test --coverage       # with coverage report
bun test tests/unit/      # unit tests only
bun test tests/integration/ # integration tests only
```

### Test philosophy

| Layer | Location | What it tests | Speed |
|-------|----------|--------------|-------|
| Unit | `tests/unit/` | Pure functions, domain logic, validation | Fast (< 1s total) |
| Integration | `tests/integration/` | Full HTTP path, real Hono app | Medium (< 5s total) |

- Unit tests must not touch the filesystem, network, or database
- Integration tests use in-memory SQLite (`:memory:`) and a test config object
- No E2E tests until the project has real users and a staging environment

---

## Adding a new provider

Providers are the most common contribution. Here is the exact checklist:

1. Create `src/providers/<name>/adapter.ts` implementing the `ProviderAdapter` interface
2. Create `src/providers/<name>/adapter.test.ts` with unit tests covering:
   - Happy path: request → response mapping
   - Streaming: SSE chunk → normalized delta mapping
   - Error cases: 429, 401, 500 from the provider API
3. Register the adapter in `src/providers/registry.ts`
4. Add the required env vars to `.env.example` with comments
5. Add a row to the provider table in `README.md`
6. Update `src/config/loader.ts` to parse the new provider's keys

---

## Pull request checklist

Before opening a PR, verify all of these pass locally:

- [ ] `bun run check` passes (lint + format)
- [ ] `bun run typecheck` passes
- [ ] `bun test` passes with no failures
- [ ] New code has tests (unit or integration as appropriate)
- [ ] `.env.example` updated if new env vars were added
- [ ] ADR written in `docs/adr/` if an architectural decision was made
- [ ] PR title follows Conventional Commits format (it becomes the squash commit message)

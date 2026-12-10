<div align="center">
  <img src="./assets/banner.svg" alt="FreeLLM — Intelligent Multi-Provider LLM Router" width="100%" />
  <br />
  <br />
  <p>
    <a href="#container-quick-start">Container Quick Start</a> &nbsp;·&nbsp;
    <a href="#routing-architecture">Routing Policies</a> &nbsp;·&nbsp;
    <a href="#supported-free-tier-providers">Supported Providers</a> &nbsp;·&nbsp;
    <a href="#openai-compatible-api">API Usage</a> &nbsp;·&nbsp;
    <a href="#runtime-environment-variables">Environment Variables</a>
  </p>
</div>

---

**FreeLLM** turns free-tier LLM APIs into a single, reliable, OpenAI-compatible gateway packaged as a unified multi-arch container. Add one API key per provider, create isolated **Project API Keys** (`sk-proj-...`) with explicit **Load** and **Quality** policies, and route traffic across providers with automatic circuit breaking and streaming failover.

## Highlights

<table>
  <thead>
    <tr>
      <th align="left">Capability</th>
      <th align="left">How FreeLLM Handles It</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td><strong>Single Key per Provider</strong></td>
      <td>No multi-account key pooling or rotation hacks that risk provider bans — configure one key per provider and fail over across <em>different</em> providers instead.</td>
    </tr>
    <tr>
      <td><strong>Strict Quality Guardrails</strong></td>
      <td>Projects set to <code>high</code> quality only use flagship models. If every high-tier provider is rate-limited or down, FreeLLM returns <code>503</code> instead of silently downgrading to a weak model.</td>
    </tr>
    <tr>
      <td><strong>Project-Scoped Keys</strong></td>
      <td>Generate separate <code>sk-proj-...</code> bearer keys per app, each with its own Load depth (<code>low</code> / <code>medium</code> / <code>high</code>), Quality tier, and per-project token/request telemetry.</td>
    </tr>
    <tr>
      <td><strong>Unified Container</strong></td>
      <td>Single <code>node:22-alpine</code> image serving the API, OpenAI <code>/v1/*</code> data plane, and React management console on one port with zero external database dependencies.</td>
    </tr>
    <tr>
      <td><strong>Zero-Config Persistence</strong></td>
      <td>Built-in <code>node:sqlite</code> in WAL mode auto-initializes inside <code>DATA_DIR</code> (default <code>/app/data</code>), surviving restarts cleanly on any mounted Docker volume or Kubernetes PVC.</td>
    </tr>
    <tr>
      <td><strong>Runtime Env Driven</strong></td>
      <td>All configuration and provider keys are read at container startup — swap secrets or CORS rules without rebuilding the image.</td>
    </tr>
  </tbody>
</table>

---

## Container Quick Start

FreeLLM ships as a production multi-stage container (`linux/amd64` and `linux/arm64`) running as unprivileged user `1000:1000` on port `8000`.

### Option 1 — Docker Compose (Recommended)

```bash
git clone https://github.com/Ronin-117/FreeLLM.git
cd FreeLLM

# Optional: copy and fill in any provider keys you want pre-seeded
cp .env.example .env

docker compose up -d --build
```

Open `http://localhost:8000` to create your workspace admin account, test provider keys, and generate your first project API key.

### Option 2 — Docker Run

```bash
docker build -t freellm:latest .

docker run -d \
  --name freellm \
  -p 8000:8000 \
  -v freellm-data:/app/data \
  -e PORT=8000 \
  -e DATA_DIR=/app/data \
  -e GEMINI_API_KEY="your-gemini-key" \
  -e GROQ_API_KEY="your-groq-key" \
  --restart unless-stopped \
  freellm:latest
```

### Option 3 — Automated Multi-Arch Docker Hub CI/CD

This repository includes [`.github/workflows/docker-publish.yml`](./.github/workflows/docker-publish.yml), which builds and pushes `linux/amd64` + `linux/arm64` images to Docker Hub on every push to `main`:

1. Add `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` in **GitHub → Settings → Secrets and variables → Actions**.
2. Push to `main` (or trigger **Actions → Build and Push Multi-Arch Docker Image** manually).
3. Pull `<your-username>/freellm:latest` in Docker, Kubernetes, Nomad, Fly.io, Railway, or any container PaaS with `/app/data` mounted for persistence and `/health` as the HTTP readiness/liveness probe.

---

## Routing Architecture

Every Project key pairs two independent controls so each client app gets predictable latency, fallback resilience, and output accuracy:

<table>
  <thead>
    <tr>
      <th align="left">Control</th>
      <th align="left">Option</th>
      <th align="left">Routing Behaviour</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td rowspan="3"><strong>Quality Tier</strong></td>
      <td><code>high</code></td>
      <td><strong>Strict flagship-only.</strong> Never falls back to <code>balanced</code> or <code>fast</code> models. Returns HTTP <code>503</code> if all flagship providers fail or are cooling down.</td>
    </tr>
    <tr>
      <td><code>balanced</code></td>
      <td>Starts with mid-to-flagship models; if Load is <code>high</code>, allows controlled fallback into fast models to preserve uptime.</td>
    </tr>
    <tr>
      <td><code>fast</code></td>
      <td>Prioritizes ultra-low-latency lightweight models (Groq LPU, Flash-Lite, 8B/small models) across configured providers.</td>
    </tr>
    <tr>
      <td rowspan="3"><strong>Load Level</strong></td>
      <td><code>low</code></td>
      <td>Up to <strong>2</strong> routing candidates (primary + 1 cross-provider backup). Best for low-traffic tools.</td>
    </tr>
    <tr>
      <td><code>medium</code></td>
      <td>Up to <strong>4</strong> cross-provider fallback hops. Balanced resilience for standard apps.</td>
    </tr>
    <tr>
      <td><code>high</code></td>
      <td>Up to <strong>12</strong> breadth-first cross-provider hops with automatic circuit breaking and <code>Retry-After</code> cooldown tracking.</td>
    </tr>
  </tbody>
</table>

For SSE streaming requests (`stream: true`), FreeLLM buffers only until the first token arrives — if the primary provider fails or returns `429` before emitting output, it transparently retries the next healthy provider in the chain.

---

## Supported Free-Tier Providers

Configured providers require **no credit card** for their free tiers (plus optional self-hosted Ollama):

<table>
  <thead>
    <tr>
      <th align="left">Provider</th>
      <th align="left">Protocol</th>
      <th align="left">Free Tier Notes</th>
      <th align="left">Env Var</th>
      <th align="left">API Console</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td><strong>Google Gemini</strong></td>
      <td>Gemini REST</td>
      <td>Generous daily quota, 1M context window</td>
      <td><code>GEMINI_API_KEY</code></td>
      <td><a href="https://aistudio.google.com/apikey">aistudio.google.com</a></td>
    </tr>
    <tr>
      <td><strong>GroqCloud</strong></td>
      <td>OpenAI</td>
      <td>~30 RPM, ~1,000 RPD on LPU inference</td>
      <td><code>GROQ_API_KEY</code></td>
      <td><a href="https://console.groq.com/keys">console.groq.com</a></td>
    </tr>
    <tr>
      <td><strong>OpenRouter</strong></td>
      <td>OpenAI</td>
      <td>20 RPM / 50 RPD on <code>:free</code> models</td>
      <td><code>OPENROUTER_API_KEY</code></td>
      <td><a href="https://openrouter.ai/keys">openrouter.ai</a></td>
    </tr>
    <tr>
      <td><strong>NVIDIA NIM</strong></td>
      <td>OpenAI</td>
      <td>~40 RPM prototyping credits on open models</td>
      <td><code>NVIDIA_API_KEY</code></td>
      <td><a href="https://build.nvidia.com">build.nvidia.com</a></td>
    </tr>
    <tr>
      <td><strong>Cohere</strong></td>
      <td>OpenAI</td>
      <td>20 RPM / 1,000 calls/month evaluation tier</td>
      <td><code>COHERE_API_KEY</code></td>
      <td><a href="https://dashboard.cohere.com/api-keys">dashboard.cohere.com</a></td>
    </tr>
    <tr>
      <td><strong>Mistral AI</strong></td>
      <td>OpenAI</td>
      <td>Experiment tier (phone verification required)</td>
      <td><code>MISTRAL_API_KEY</code></td>
      <td><a href="https://console.mistral.ai/api-keys">console.mistral.ai</a></td>
    </tr>
    <tr>
      <td><strong>Ollama</strong></td>
      <td>OpenAI</td>
      <td>Unlimited local or private-network models</td>
      <td><code>OLLAMA_BASE_URL</code></td>
      <td><a href="https://ollama.com">ollama.com</a></td>
    </tr>
  </tbody>
</table>

---

## OpenAI-Compatible API

Authenticate requests to `/v1/*` with any **Project API Key** (`sk-proj-...`) created in the dashboard. Use `"model": "auto"` to let the project's Load & Quality policy select the route, or `"provider:model"` (e.g. `"groq:llama-3.3-70b-versatile"`) to prefer a specific model first.

```bash
curl http://localhost:8000/v1/chat/completions \
  -H "Authorization: Bearer sk-proj-your-project-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "messages": [{"role": "user", "content": "Explain consistent hashing in 3 bullets."}]
  }'
```

```ts
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "http://localhost:8000/v1",
  apiKey: process.env.FREELLM_PROJECT_KEY,
});

const response = await client.chat.completions.create({
  model: "auto",
  messages: [{ role: "user", content: "Hello!" }],
});
```

Every `/v1/chat/completions` response includes routing telemetry headers:
- `X-Router-Provider` — provider that fulfilled the request
- `X-Router-Model` — concrete upstream model ID used
- `X-Router-Fallback-Depth` — number of fallback hops taken (`0` = primary succeeded)
- `X-Router-Attempts` — total upstream attempts made
- `X-Router-Latency-Ms` — total routing time in ms (or time-to-first-chunk for streams)

Optional per-request override headers: `X-Router-Load` (`low|medium|high`), `X-Router-Quality` (`high|balanced|fast`), and `X-Router-Timeout-Ms` (`2000..120000`).

---

## Runtime Environment Variables

All environment variables are optional; provider keys can also be added, edited, and live-tested inside the web console after startup.

<details>
  <summary><strong>View all runtime environment variables</strong></summary>
  <br />
  <table>
    <thead>
      <tr>
        <th align="left">Variable</th>
        <th align="left">Default</th>
        <th align="left">Description</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td><code>PORT</code></td>
        <td><code>8000</code> (container) / <code>3000</code> (dev)</td>
        <td>HTTP listen port</td>
      </tr>
      <tr>
        <td><code>HOST</code></td>
        <td><code>0.0.0.0</code></td>
        <td>Bind address</td>
      </tr>
      <tr>
        <td><code>DATA_DIR</code></td>
        <td><code>/app/data</code> (or <code>./data</code>)</td>
        <td>Directory for persistent SQLite storage (<code>router.db</code>)</td>
      </tr>
      <tr>
        <td><code>CORS_ORIGINS</code></td>
        <td><code>*</code></td>
        <td>Allowed CORS origins (comma-separated)</td>
      </tr>
      <tr>
        <td><code>SESSION_SECRET</code></td>
        <td>Auto-generated in SQLite</td>
        <td>Optional explicit HMAC secret for browser session cookies</td>
      </tr>
      <tr>
        <td><code>APP_NAME</code></td>
        <td><code>FreeLLM</code></td>
        <td>Display name shown in UI and OpenRouter attribution header</td>
      </tr>
      <tr>
        <td><code>LOG_LEVEL</code></td>
        <td><code>info</code></td>
        <td><code>trace</code>, <code>debug</code>, <code>info</code>, <code>warn</code>, or <code>error</code></td>
      </tr>
      <tr>
        <td><code>REQUEST_TIMEOUT_MS</code></td>
        <td><code>45000</code></td>
        <td>Per-hop upstream timeout in milliseconds</td>
      </tr>
      <tr>
        <td><code>CIRCUIT_BREAKER_THRESHOLD</code></td>
        <td><code>2</code></td>
        <td>Consecutive provider failures before tripping circuit</td>
      </tr>
      <tr>
        <td><code>CIRCUIT_BREAKER_RESET_SECONDS</code></td>
        <td><code>45</code></td>
        <td>Cooldown seconds before probing an open circuit</td>
      </tr>
      <tr>
        <td><code>GEMINI_API_KEY</code> … <code>OLLAMA_BASE_URL</code></td>
        <td>Unset</td>
        <td>Optional initial provider credentials seeded on first boot</td>
      </tr>
    </tbody>
  </table>
</details>

---

## Local Development

Requires **Node.js 22+** (uses built-in `node:sqlite`).

```bash
npm install
npm run build
npm run dev
```

<details>
  <summary><strong>Repository layout</strong></summary>

```text
src/
  app.ts                  Hono HTTP server, CORS, static UI, health & config endpoints
  config.ts               Runtime environment validation (Zod)
  index.ts                Entrypoint & graceful shutdown
  auth/service.ts         scrypt passwords, HMAC session cookies, SHA-256 key hashing
  db/database.ts          node:sqlite WAL persistence & schema initialization
  providers/catalog.ts    Free-tier provider registry & quality model pools
  providers/adapters.ts   Gemini & OpenAI-compatible HTTP/SSE adapters
  router/planner.ts       Load & Quality candidate chain builder
  router/executor.ts      Failover executor for standard & streamed completions
  router/circuit-breaker.ts Per-provider circuit breaker & Retry-After cooldowns
  routes/                 Auth, providers, projects, usage, playground, and /v1/* routes
packages/ui/              React + Vite management console (builds to dist/ui)
Dockerfile                Multi-stage, multi-arch, non-root (UID 1000) production image
docker-compose.yml        Local & self-hosted container deployment
```

</details>

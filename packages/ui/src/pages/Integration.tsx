import { useEffect, useState } from "react";
import { AuthError, type ProjectItem, api } from "../lib/api";

interface IntegrationProps {
  onUnauth: () => void;
}

type PromptScope = "full" | "text";
type SnippetLang = "ts" | "py" | "curl";

function buildAgentPrompt(params: {
  baseUrl: string;
  scope: PromptScope;
  project: ProjectItem | null;
}): string {
  const { baseUrl, scope, project } = params;
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const policyLine = project
    ? `Target Project Policy: "${project.name}" (default load="${project.loadLevel}", quality="${project.qualityTier}", key prefix="${project.keyPrefix}").`
    : `Use a Project API key ("sk-proj-...") created in the FreeLLM Projects tab.`;

  const baseInstructions = [
    "Replace direct LLM provider SDKs/HTTP calls in this codebase with FreeLLM's OpenAI-compatible gateway.",
    "",
    "1. Environment & Auth",
    `- Base URL env var: FREELLM_BASE_URL=${cleanBase}/v1`,
    "- API Key env var:  FREELLM_API_KEY=<sk-proj-...> (send as Authorization: Bearer $FREELLM_API_KEY; never hardcode or expose in client-side code).",
    `- ${policyLine}`,
    "- Use the standard OpenAI SDK (baseURL / base_url pointed at FREELLM_BASE_URL) OR standard HTTP POST calls.",
    "",
    "2. Endpoints",
    `- POST ${cleanBase}/v1/chat/completions  (chat completions, streaming SSE, tools, JSON, vision)`,
    `- GET  ${cleanBase}/v1/models            (returns "auto" + configured "provider:model" IDs)`,
    `- GET  ${cleanBase}/health               (unauthenticated liveness probe -> {"status":"ok"})`,
    "",
    "3. Request Contract",
    '- "model": Always default to "auto" so FreeLLM routes by live provider health, latency, and the project\'s Load/Quality policy. Non-prefixed model names (e.g., "default") also auto-route cleanly; only "provider:model" (e.g., "groq:llama-3.3-70b-versatile") pins a specific upstream model first.',
    '- "messages": Ordered list supporting roles "system", "developer", "user", "assistant", and "tool". FreeLLM translates system/developer prompts natively (including Gemini systemInstruction). Multi-turn history is client-managed: pass the full ordered messages array each turn.',
    '- Standard parameters supported: "temperature", "max_tokens" (or "max_completion_tokens"), "top_p", "stop", "seed", "presence_penalty", "frequency_penalty".',
    '- Streaming: pass "stream": true (and optional "stream_options": {"include_usage": true}) for standard OpenAI SSE chunks ("data: {...}\\n\\n" ending in "data: [DONE]\\n\\n"). Pre-first-token failures fail over automatically before streaming begins.',
  ];

  const fullExtras = [
    "",
    "4. Full Capabilities (Natively Translated Across Providers)",
    '- Tool / Function Calling: pass OpenAI "tools" (type: "function"), "tool_choice" ("none" | "auto" | "required" | {"type":"function","function":{"name":"..."}}), assistant "tool_calls", and "role": "tool" messages.',
    '- Structured JSON Output: pass "response_format": {"type": "json_object"} or {"type": "json_schema", "json_schema": {"name": "...", "strict": true, "schema": {...}}}.',
    '- Multimodal Vision: pass message "content" as [{"type":"text","text":"..."}, {"type":"image_url","image_url":{"url":"data:image/png;base64,..."}}].',
    "- Optional Per-Request Override Headers:",
    '  - "X-Router-Load: low | medium | high"       (fallback depth: 2 / 4 / 12 steps)',
    '  - "X-Router-Quality: high | balanced | fast" ("high" strictly uses flagship models and never downgrades)',
    '  - "X-Router-Timeout-Ms: <ms>"                (optional total wall-clock budget across retries, 2000..120000)',
    '  - "X-Request-ID: <uuid>"                     (optional correlation ID echoed in response)',
  ];

  const sectionNum = scope === "full" ? "5" : "4";
  const responseAndErrors = [
    "",
    `${sectionNum}. Response Contract, Headers & Error Semantics`,
    '- Success (HTTP 200): standard OpenAI completion object -> read choices[0].message.content (or choices[0].message.tool_calls), choices[0].finish_reason, usage, and model ("<provider>/<model>").',
    "- Atomic Guarantee: intermediate failed upstream attempts or empty upstream responses never leak into choices[0].message.content.",
    "- Diagnostic Response Headers (log on backend):",
    "  - X-Router-Provider, X-Router-Model",
    "  - X-Router-Fallback-Depth (0 = primary succeeded, 1+ = fallback hop)",
    "  - X-Router-Attempts (total upstream attempts made)",
    "  - X-Router-Latency-Ms (total routing ms, or stream time-to-first-chunk)",
    "  - X-Request-ID",
    "- Error Responses (non-200; never 200 OK with error text in content):",
    '  - 400: invalid JSON or malformed payload ("code": "invalid_request")',
    "  - 401: missing, invalid, or disabled project key",
    '  - 503: all healthy routes exhausted or cooled down ("code": "no_healthy_route", includes "attempts"). Always check resp.ok / raise_for_status() before persisting or displaying output.',
    "",
    `${Number(sectionNum) + 1}. Implementation Checklist`,
    "- Remove provider-specific adapters/workarounds (no custom Gemini formatting or manual multi-provider fallback loops in app code).",
    "- Keep client HTTP timeouts aligned with your X-Router-Timeout-Ms (if set) or project Load/Quality setting.",
    "- Log X-Router-Provider, X-Router-Model, X-Router-Attempts, and X-Router-Latency-Ms on every call.",
  ];

  return [...baseInstructions, ...(scope === "full" ? fullExtras : []), ...responseAndErrors].join(
    "\n",
  );
}

function buildSnippet(lang: SnippetLang, baseUrl: string): string {
  const v1Base = `${baseUrl.replace(/\/+$/, "")}/v1`;
  if (lang === "ts") {
    return `import OpenAI from "openai";

const llm = new OpenAI({
  baseURL: process.env.FREELLM_BASE_URL ?? "${v1Base}",
  apiKey: process.env.FREELLM_API_KEY,
});

const res = await llm.chat.completions.create({
  model: "auto",
  messages: [
    { role: "system", content: "Be concise." },
    { role: "user", content: "Summarize zero-trust networking." },
  ],
  temperature: 0.2,
  max_tokens: 512,
});

console.log(res.choices[0]?.message?.content);`;
  }

  if (lang === "py") {
    return `import os
import httpx

resp = httpx.post(
    f"{os.environ.get('FREELLM_BASE_URL', '${v1Base}')}/chat/completions",
    headers={"Authorization": f"Bearer {os.environ['FREELLM_API_KEY']}"},
    json={
        "model": "auto",
        "messages": [
            {"role": "system", "content": "Be concise."},
            {"role": "user", "content": "Summarize zero-trust networking."},
        ],
        "temperature": 0.2,
        "max_tokens": 512,
    },
    timeout=30.0,
)
resp.raise_for_status()
print(resp.headers.get("X-Router-Provider"), resp.headers.get("X-Router-Model"))
print(resp.json()["choices"][0]["message"]["content"])`;
  }

  return `curl -i -X POST "${v1Base}/chat/completions" \\
  -H "Authorization: Bearer $FREELLM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "auto",
    "messages": [
      {"role": "system", "content": "Be concise."},
      {"role": "user", "content": "Hello"}
    ]
  }'`;
}

export function Integration({ onUnauth }: IntegrationProps) {
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [baseUrl, setBaseUrl] = useState<string>(() => window.location.origin);
  const [scope, setScope] = useState<PromptScope>("full");
  const [snippetLang, setSnippetLang] = useState<SnippetLang>("ts");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.projects
      .list()
      .then((res) => {
        if (cancelled) return;
        setProjects(res.projects);
        const first = res.projects[0];
        if (first) setSelectedProjectId(first.id);
      })
      .catch((err) => {
        if (err instanceof AuthError) onUnauth();
      });
    return () => {
      cancelled = true;
    };
  }, [onUnauth]);

  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? null;
  const agentPrompt = buildAgentPrompt({ baseUrl, scope, project: activeProject });
  const codeSnippet = buildSnippet(snippetLang, baseUrl);

  async function copyValue(id: string, text: string) {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((prev) => (prev === id ? null : prev));
    }, 1800);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em" }}>
          API Integration & Agent Prompt
        </h1>
        <p style={{ margin: "6px 0 0", fontSize: 13.5, color: "var(--text-secondary)" }}>
          Drop-in integration specification for any backend or coding agent — complete capabilities, headers, and error contracts with zero guesswork.
        </p>
      </div>

      {/* Prompt configuration controls */}
      <div
        className="panel"
        style={{
          padding: 18,
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
          gap: 14,
        }}
      >
        <div>
          <label htmlFor="int-base-url" className="field-label">
            Router Base Origin
          </label>
          <input
            id="int-base-url"
            type="url"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://your-router-domain"
            className="field-input mono"
            style={{ fontSize: 12.5 }}
          />
        </div>

        <div>
          <label htmlFor="int-project" className="field-label">
            Target Project Policy
          </label>
          <select
            id="int-project"
            value={selectedProjectId}
            onChange={(e) => setSelectedProjectId(e.target.value)}
            className="field-select"
          >
            <option value="">Generic (any sk-proj-... key)</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.qualityTier} · {p.loadLevel})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="int-scope" className="field-label">
            Prompt Scope
          </label>
          <select
            id="int-scope"
            value={scope}
            onChange={(e) => setScope(e.target.value as PromptScope)}
            className="field-select"
          >
            <option value="full">Full (Text, Streaming, Tools, JSON, Vision, Overrides)</option>
            <option value="text">Minimal (Text Generation & Streaming Only)</option>
          </select>
        </div>
      </div>

      {/* Agent Copy-Paste Prompt */}
      <section className="panel-gold-top" style={{ padding: 22 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 16,
            marginBottom: 14,
            flexWrap: "wrap",
          }}
        >
          <div>
            <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>Agent Integration Prompt</h2>
            <p style={{ margin: "3px 0 0", fontSize: 12.5, color: "var(--text-secondary)" }}>
              Paste directly into any project&apos;s coding agent to replace direct LLM calls with FreeLLM.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void copyValue("prompt", agentPrompt)}
            className="btn btn-primary"
          >
            {copiedId === "prompt" ? "Copied Prompt" : "Copy Agent Prompt"}
          </button>
        </div>

        <pre
          className="mono"
          style={{
            margin: 0,
            padding: 16,
            borderRadius: 6,
            background: "var(--bg-input)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
            fontSize: 12,
            lineHeight: 1.65,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          {agentPrompt}
        </pre>
      </section>

      {/* Clear-cut Contract Table */}
      <section className="panel" style={{ overflow: "hidden" }}>
        <div style={{ padding: "14px 20px", borderBottom: "1px solid var(--border-subtle)" }}>
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>API Contract Summary</h2>
        </div>

        <div style={{ overflowX: "auto" }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Value / Format</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td style={{ fontWeight: 500 }}>Chat Endpoint</td>
                <td className="mono" style={{ fontSize: 12, color: "var(--gold-text)" }}>
                  POST /v1/chat/completions
                </td>
                <td style={{ color: "var(--text-secondary)" }}>
                  OpenAI Chat Completions schema (standard, SSE streaming, tools, JSON, multimodal)
                </td>
              </tr>
              <tr>
                <td style={{ fontWeight: 500 }}>Models Endpoint</td>
                <td className="mono" style={{ fontSize: 12 }}>
                  GET /v1/models
                </td>
                <td style={{ color: "var(--text-secondary)" }}>
                  Returns <code>auto</code> plus configured <code>provider:model</code> IDs
                </td>
              </tr>
              <tr>
                <td style={{ fontWeight: 500 }}>Auth Header</td>
                <td className="mono" style={{ fontSize: 12 }}>
                  Authorization: Bearer sk-proj-...
                </td>
                <td style={{ color: "var(--text-secondary)" }}>
                  Project key carries default Load & Quality policy
                </td>
              </tr>
              <tr>
                <td style={{ fontWeight: 500 }}>Default Model</td>
                <td className="mono" style={{ fontSize: 12 }}>
                  &quot;model&quot;: &quot;auto&quot;
                </td>
                <td style={{ color: "var(--text-secondary)" }}>
                  Adaptive health/latency routing, circuit breaking, and cross-provider fallback
                </td>
              </tr>
              <tr>
                <td style={{ fontWeight: 500 }}>Optional Request Headers</td>
                <td className="mono" style={{ fontSize: 12 }}>
                  X-Router-Load / Quality / Timeout-Ms
                </td>
                <td style={{ color: "var(--text-secondary)" }}>
                  Per-call overrides (<code>low|medium|high</code>, <code>high|balanced|fast</code>, <code>2000..120000</code> ms budget)
                </td>
              </tr>
              <tr>
                <td style={{ fontWeight: 500 }}>Response Headers</td>
                <td className="mono" style={{ fontSize: 12 }}>
                  X-Router-Provider / Model / Fallback-Depth / Attempts / Latency-Ms
                </td>
                <td style={{ color: "var(--text-secondary)" }}>
                  Diagnostic metadata returned on every completion (plus <code>X-Request-ID</code>)
                </td>
              </tr>
              <tr>
                <td style={{ fontWeight: 500 }}>Failure Statuses</td>
                <td className="mono" style={{ fontSize: 12 }}>
                  400 / 401 / 503
                </td>
                <td style={{ color: "var(--text-secondary)" }}>
                  Clean non-200 JSON errors (<code>no_healthy_route</code> on 503); never leaks partial failures into content
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* Minimal SDK Snippets */}
      <section className="panel" style={{ padding: 20 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            marginBottom: 14,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              onClick={() => setSnippetLang("ts")}
              className={snippetLang === "ts" ? "btn btn-primary" : "btn btn-ghost"}
              style={{ padding: "6px 12px", fontSize: 12 }}
            >
              TypeScript (OpenAI SDK)
            </button>
            <button
              type="button"
              onClick={() => setSnippetLang("py")}
              className={snippetLang === "py" ? "btn btn-primary" : "btn btn-ghost"}
              style={{ padding: "6px 12px", fontSize: 12 }}
            >
              Python (httpx)
            </button>
            <button
              type="button"
              onClick={() => setSnippetLang("curl")}
              className={snippetLang === "curl" ? "btn btn-primary" : "btn btn-ghost"}
              style={{ padding: "6px 12px", fontSize: 12 }}
            >
              cURL
            </button>
          </div>

          <button
            type="button"
            onClick={() => void copyValue("snippet", codeSnippet)}
            className="btn btn-ghost"
            style={{ padding: "6px 12px", fontSize: 12 }}
          >
            {copiedId === "snippet" ? "Copied" : "Copy Snippet"}
          </button>
        </div>

        <pre
          className="mono"
          style={{
            margin: 0,
            padding: 16,
            borderRadius: 6,
            background: "var(--bg-input)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
            fontSize: 12,
            lineHeight: 1.6,
            overflowX: "auto",
          }}
        >
          {codeSnippet}
        </pre>
      </section>
    </div>
  );
}

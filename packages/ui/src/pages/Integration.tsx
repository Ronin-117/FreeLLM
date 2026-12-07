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
    ? `Configured Project: "${project.name}" (default load="${project.loadLevel}", quality="${project.qualityTier}", key prefix="${project.keyPrefix}").`
    : `Use a Project API key ("sk-proj-...") created in the FreeLLM Projects tab.`;

  const baseInstructions = [
    "Integrate FreeLLM as the LLM backend using the standard OpenAI-compatible HTTP API.",
    "",
    "1. Connection & Auth",
    `- Base URL: ${cleanBase}/v1`,
    "- Auth Header: Authorization: Bearer <FREELLM_API_KEY> (read from env var FREELLM_API_KEY; never hardcode).",
    `- ${policyLine}`,
    "",
    "2. Endpoints",
    `- POST ${cleanBase}/v1/chat/completions`,
    `- GET  ${cleanBase}/v1/models`,
    `- GET  ${cleanBase}/health (returns {"status":"ok"})`,
    "",
    "3. Request Rules",
    '- Always send "model": "auto" by default so FreeLLM handles provider selection, load balancing, and automatic failover.',
    '- Only pass an explicit "provider:model" ID (from GET /v1/models) when a user explicitly pins a model.',
    '- Keep conversation state/history on the client/app side and pass the full ordered "messages" array (system/developer/user/assistant) for multi-turn continuous chat.',
    '- Use "stream": true for interactive UI responses (standard OpenAI SSE chunks ending in "data: [DONE]").',
  ];

  const fullExtras = [
    "",
    "4. Advanced Capabilities (Supported Natively)",
    '- Tool / Function Calling: pass OpenAI "tools", "tool_choice", assistant "tool_calls", and "role": "tool" messages.',
    '- Structured JSON Output: pass "response_format": {"type": "json_object"} or {"type": "json_schema", "json_schema": {...}}.',
    '- Multimodal Input: pass "content": [{"type":"text","text":"..."}, {"type":"image_url","image_url":{"url":"data:image/png;base64,..."}}].',
    '- Optional Per-Request Policy Overrides: send headers "X-Router-Load: low|medium|high" and "X-Router-Quality: high|balanced|fast".',
  ];

  const errorHandling = [
    "",
    `${scope === "full" ? "5" : "4"}. Telemetry & Error Handling`,
    '- Read response headers "X-Router-Provider", "X-Router-Model", and "X-Router-Fallback-Depth" for logging/debugging.',
    '- Handle HTTP 503 ("code": "no_healthy_route") gracefully (occurs if all providers fail or when quality="high" refuses to downgrade below flagship models).',
    "- Do not invent custom routes or expose provider keys in frontend code; call FreeLLM from backend or with a scoped project key.",
  ];

  return [...baseInstructions, ...(scope === "full" ? fullExtras : []), ...errorHandling].join("\n");
}

function buildSnippet(lang: SnippetLang, baseUrl: string): string {
  const v1Base = `${baseUrl.replace(/\/+$/, "")}/v1`;
  if (lang === "ts") {
    return `import OpenAI from "openai";

const llm = new OpenAI({
  baseURL: "${v1Base}",
  apiKey: process.env.FREELLM_API_KEY,
});

const res = await llm.chat.completions.create({
  model: "auto",
  messages: [
    { role: "system", content: "Be concise." },
    { role: "user", content: "Summarize zero-trust networking." },
  ],
});

console.log(res.choices[0]?.message?.content);`;
  }

  if (lang === "py") {
    return `import os
from openai import OpenAI

client = OpenAI(
    base_url="${v1Base}",
    api_key=os.environ["FREELLM_API_KEY"],
)

res = client.chat.completions.create(
    model="auto",
    messages=[
        {"role": "system", "content": "Be concise."},
        {"role": "user", "content": "Summarize zero-trust networking."},
    ],
)

print(res.choices[0].message.content)`;
  }

  return `curl -X POST "${v1Base}/chat/completions" \\
  -H "Authorization: Bearer $FREELLM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "auto",
    "messages": [{"role": "user", "content": "Hello"}]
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
          Copy-ready integration prompt for coding agents plus the finalized OpenAI-compatible contract.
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
            <option value="full">Full (Text, Streaming, Tools, JSON, Vision)</option>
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
              Paste directly into your coding agent so it integrates FreeLLM accurately on the first attempt.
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
                  OpenAI Chat Completions schema (standard, streaming, tools, JSON, multimodal)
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
                  "model": "auto"
                </td>
                <td style={{ color: "var(--text-secondary)" }}>
                  Automatic cross-provider selection, circuit breaking, and fallback
                </td>
              </tr>
              <tr>
                <td style={{ fontWeight: 500 }}>Optional Overrides</td>
                <td className="mono" style={{ fontSize: 12 }}>
                  X-Router-Load / X-Router-Quality
                </td>
                <td style={{ color: "var(--text-secondary)" }}>
                  Per-request override (<code>low|medium|high</code> and <code>high|balanced|fast</code>)
                </td>
              </tr>
              <tr>
                <td style={{ fontWeight: 500 }}>Response Headers</td>
                <td className="mono" style={{ fontSize: 12 }}>
                  X-Router-Provider / Model / Fallback-Depth
                </td>
                <td style={{ color: "var(--text-secondary)" }}>
                  Identifies winning provider, model, and fallback hops taken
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
              Python (OpenAI SDK)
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

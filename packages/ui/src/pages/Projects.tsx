import { useCallback, useEffect, useState } from "react";
import {
  AuthError,
  type ChainStep,
  type LoadLevel,
  type ProjectItem,
  type QualityTier,
  api,
  formatNumber,
  formatTokens,
} from "../lib/api";

interface ProjectsProps {
  onUnauth: () => void;
}

const LOAD_OPTIONS: Array<{ value: LoadLevel; label: string; detail: string }> = [
  { value: "low", label: "Low load", detail: "Short chain (up to 2 providers) · minimal latency" },
  { value: "medium", label: "Medium load", detail: "Balanced chain (up to 4 cross-provider steps)" },
  { value: "high", label: "High load", detail: "Deep resilience (up to 12 fallback steps across providers)" },
];

const QUALITY_OPTIONS: Array<{ value: QualityTier; label: string; detail: string }> = [
  {
    value: "high",
    label: "High quality (Strict)",
    detail: "Accurate flagship models only · fails with 503 instead of downgrading",
  },
  {
    value: "balanced",
    label: "Balanced",
    detail: "Strong mid-tier & flagship models · good accuracy and generous quotas",
  },
  {
    value: "fast",
    label: "Fast (Low latency)",
    detail: "Lightweight high-speed models · prioritizes throughput",
  },
];

export function Projects({ onUnauth }: ProjectsProps) {
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [loadLevel, setLoadLevel] = useState<LoadLevel>("high");
  const [qualityTier, setQualityTier] = useState<QualityTier>("high");
  const [previewChain, setPreviewChain] = useState<ChainStep[]>([]);
  const [creating, setCreating] = useState(false);

  const [revealedKey, setRevealedKey] = useState<{ projectName: string; apiKey: string } | null>(
    null,
  );
  const [copied, setCopied] = useState(false);

  const loadProjects = useCallback(async () => {
    try {
      const res = await api.projects.list();
      setProjects(res.projects);
    } catch (err) {
      if (err instanceof AuthError) {
        onUnauth();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [onUnauth]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    let cancelled = false;
    api.projects
      .previewChain(loadLevel, qualityTier)
      .then((res) => {
        if (!cancelled) setPreviewChain(res.chain);
      })
      .catch(() => {
        if (!cancelled) setPreviewChain([]);
      });
    return () => {
      cancelled = true;
    };
  }, [loadLevel, qualityTier]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const res = await api.projects.create({
        name: name.trim(),
        loadLevel,
        qualityTier,
      });
      setRevealedKey({ projectName: res.project.name, apiKey: res.apiKey });
      setCopied(false);
      setName("");
      await loadProjects();
    } catch (err) {
      if (err instanceof AuthError) {
        onUnauth();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  async function handlePolicyChange(
    project: ProjectItem,
    patch: { loadLevel?: LoadLevel; qualityTier?: QualityTier; enabled?: boolean },
  ) {
    try {
      await api.projects.update(project.id, patch);
      await loadProjects();
    } catch (err) {
      if (err instanceof AuthError) {
        onUnauth();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRotate(project: ProjectItem) {
    try {
      const res = await api.projects.rotateKey(project.id);
      setRevealedKey({ projectName: project.name, apiKey: res.apiKey });
      setCopied(false);
      await loadProjects();
    } catch (err) {
      if (err instanceof AuthError) {
        onUnauth();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDelete(project: ProjectItem) {
    try {
      await api.projects.remove(project.id);
      await loadProjects();
    } catch (err) {
      if (err instanceof AuthError) {
        onUnauth();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function copyText(val: string) {
    await navigator.clipboard.writeText(val);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "https://your-router";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em" }}>
          Projects & API Keys
        </h1>
        <p style={{ margin: "6px 0 0", fontSize: 13.5, color: "var(--text-secondary)" }}>
          Generate dedicated OpenAI-compatible API keys for each app. Choose expected load and quality constraints to control the fallback chain.
        </p>
      </div>

      {revealedKey && (
        <div
          className="panel"
          style={{
            padding: 18,
            borderColor: "var(--gold-line-strong)",
            background: "rgba(212, 175, 55, 0.04)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              marginBottom: 10,
            }}
          >
            <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--gold-text)" }}>
              Project API Key Created — {revealedKey.projectName}
            </div>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ padding: "4px 10px", fontSize: 12 }}
              onClick={() => setRevealedKey(null)}
            >
              Dismiss
            </button>
          </div>

          <p style={{ margin: "0 0 10px", fontSize: 12.5, color: "var(--text-secondary)" }}>
            Copy this key now. For security, only the masked prefix is stored for future display.
          </p>

          <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12 }}>
            <code
              className="mono"
              style={{
                flex: 1,
                padding: "9px 12px",
                background: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 6,
                fontSize: 13,
                color: "var(--text-primary)",
                overflowX: "auto",
              }}
            >
              {revealedKey.apiKey}
            </code>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void copyText(revealedKey.apiKey)}
            >
              {copied ? "Copied" : "Copy key"}
            </button>
          </div>

          <div
            className="mono"
            style={{
              padding: "10px 12px",
              background: "var(--bg-canvas)",
              border: "1px solid var(--border-subtle)",
              borderRadius: 6,
              fontSize: 12,
              color: "var(--text-secondary)",
              overflowX: "auto",
              whiteSpace: "pre",
            }}
          >
            {`curl ${origin}/v1/chat/completions \\\n  -H "Authorization: Bearer ${revealedKey.apiKey}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"auto","messages":[{"role":"user","content":"Hello"}]}'`}
          </div>
        </div>
      )}

      {/* Create project panel */}
      <form onSubmit={handleCreate} className="panel-gold-top" style={{ padding: 22 }}>
        <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 16 }}>
          Create New Project Key
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
            gap: 14,
          }}
        >
          <div>
            <label htmlFor="proj-name" className="field-label">
              Project name
            </label>
            <input
              id="proj-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Research Assistant"
              className="field-input"
            />
          </div>

          <div>
            <label htmlFor="proj-load" className="field-label">
              Expected load (fallback depth)
            </label>
            <select
              id="proj-load"
              value={loadLevel}
              onChange={(e) => setLoadLevel(e.target.value as LoadLevel)}
              className="field-select"
            >
              {LOAD_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 5 }}>
              {LOAD_OPTIONS.find((o) => o.value === loadLevel)?.detail}
            </div>
          </div>

          <div>
            <label htmlFor="proj-quality" className="field-label">
              Response quality policy
            </label>
            <select
              id="proj-quality"
              value={qualityTier}
              onChange={(e) => setQualityTier(e.target.value as QualityTier)}
              className="field-select"
            >
              {QUALITY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 5 }}>
              {QUALITY_OPTIONS.find((o) => o.value === qualityTier)?.detail}
            </div>
          </div>
        </div>

        {/* Live Fallback Chain Preview */}
        <div
          style={{
            marginTop: 18,
            paddingTop: 14,
            borderTop: "1px solid var(--border-subtle)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 8,
            }}
          >
            <span style={{ fontSize: 12, color: "var(--text-secondary)", fontWeight: 500 }}>
              Planned Execution Chain ({previewChain.length} steps based on your configured providers)
            </span>
          </div>

          {previewChain.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--status-warn)" }}>
              No enabled providers have an API key yet. Add at least one provider key in Providers.
            </div>
          ) : (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "6px 14px",
                fontSize: 12,
                color: "var(--text-secondary)",
              }}
            >
              {previewChain.map((step, idx) => (
                <span key={`${step.providerId}-${step.modelId}`} className="mono">
                  <span style={{ color: "var(--gold-text)" }}>
                    {String(idx + 1).padStart(2, "0")}.
                  </span>{" "}
                  {step.providerId}/{step.modelId}
                  {idx < previewChain.length - 1 ? " →" : ""}
                </span>
              ))}
            </div>
          )}
        </div>

        {error && (
          <div style={{ marginTop: 12, fontSize: 12.5, color: "#f87171" }}>{error}</div>
        )}

        <div style={{ marginTop: 16, display: "flex", justifyContent: "flex-end" }}>
          <button type="submit" disabled={creating || !name.trim()} className="btn btn-primary">
            {creating ? "Generating Key..." : "Generate Project API Key"}
          </button>
        </div>
      </form>

      {/* Existing projects table */}
      <div className="panel" style={{ overflow: "hidden" }}>
        <div
          style={{
            padding: "14px 18px",
            borderBottom: "1px solid var(--border-subtle)",
            fontSize: 14,
            fontWeight: 600,
          }}
        >
          Active Projects ({projects.length})
        </div>

        {loading ? (
          <p style={{ padding: 20, color: "var(--text-muted)", fontSize: 13 }}>Loading projects...</p>
        ) : projects.length === 0 ? (
          <p style={{ padding: 24, color: "var(--text-muted)", fontSize: 13, textAlign: "center" }}>
            No projects yet. Create one above to get an OpenAI-compatible API key.
          </p>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Project</th>
                <th>Load</th>
                <th>Quality</th>
                <th style={{ textAlign: "right" }}>Chain</th>
                <th style={{ textAlign: "right" }}>Usage</th>
                <th style={{ textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((proj) => (
                <tr key={proj.id}>
                  <td>
                    <div style={{ fontWeight: 500, color: proj.enabled ? "var(--text-primary)" : "var(--text-muted)" }}>
                      {proj.name}
                    </div>
                    <div className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
                      {proj.keyPrefix} · {proj.enabled ? "active" : "disabled"}
                    </div>
                  </td>
                  <td>
                    <select
                      aria-label={`Load for ${proj.name}`}
                      value={proj.loadLevel}
                      onChange={(e) =>
                        void handlePolicyChange(proj, { loadLevel: e.target.value as LoadLevel })
                      }
                      className="field-select"
                      style={{ padding: "5px 8px", fontSize: 12.5, width: 120 }}
                    >
                      <option value="low">Low</option>
                      <option value="medium">Medium</option>
                      <option value="high">High</option>
                    </select>
                  </td>
                  <td>
                    <select
                      aria-label={`Quality for ${proj.name}`}
                      value={proj.qualityTier}
                      onChange={(e) =>
                        void handlePolicyChange(proj, { qualityTier: e.target.value as QualityTier })
                      }
                      className="field-select"
                      style={{ padding: "5px 8px", fontSize: 12.5, width: 135 }}
                    >
                      <option value="high">High (Strict)</option>
                      <option value="balanced">Balanced</option>
                      <option value="fast">Fast</option>
                    </select>
                  </td>
                  <td className="tabular-nums" style={{ textAlign: "right", color: "var(--gold-text)" }}>
                    {proj.chainLength ?? 0} steps
                  </td>
                  <td className="tabular-nums" style={{ textAlign: "right", color: "var(--text-secondary)" }}>
                    {formatNumber(proj.totalRequests)} req · {formatTokens(proj.totalTokens)} tok
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <div style={{ display: "inline-flex", gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ padding: "4px 9px", fontSize: 12 }}
                        onClick={() => void handlePolicyChange(proj, { enabled: !proj.enabled })}
                      >
                        {proj.enabled ? "Disable" : "Enable"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ padding: "4px 9px", fontSize: 12 }}
                        onClick={() => void handleRotate(proj)}
                      >
                        Rotate key
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger"
                        style={{ padding: "4px 9px", fontSize: 12 }}
                        onClick={() => void handleDelete(proj)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

import { useCallback, useEffect, useState } from "react";
import {
  AuthError,
  type ProjectItem,
  type RequestLog,
  api,
  formatNumber,
  timeAgo,
} from "../lib/api";

interface UsageProps {
  onUnauth: () => void;
}

export function Usage({ onUnauth }: UsageProps) {
  const [logs, setLogs] = useState<RequestLog[]>([]);
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [projectId, setProjectId] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [logsRes, projRes] = await Promise.all([
        api.usage.logs(100, projectId || null),
        api.projects.list(),
      ]);
      setLogs(logsRes.logs);
      setProjects(projRes.projects);
    } catch (err) {
      if (err instanceof AuthError) {
        onUnauth();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [onUnauth, projectId]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 10_000);
    return () => clearInterval(timer);
  }, [load]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div
        style={{
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
          gap: 16,
          flexWrap: "wrap",
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em" }}>
            Request Logs
          </h1>
          <p style={{ margin: "6px 0 0", fontSize: 13.5, color: "var(--text-secondary)" }}>
            Recent routing attempts, fallback hops, latencies, and upstream errors.
          </p>
        </div>

        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <select
            aria-label="Filter by project"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            className="field-select"
            style={{ width: 200 }}
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button type="button" className="btn btn-ghost" onClick={() => void load()}>
            Refresh
          </button>
        </div>
      </div>

      {error && <p style={{ color: "#f87171", fontSize: 13 }}>{error}</p>}

      <div className="panel" style={{ overflow: "hidden" }}>
        {loading && logs.length === 0 ? (
          <p style={{ padding: 20, color: "var(--text-muted)", fontSize: 13 }}>Loading logs...</p>
        ) : logs.length === 0 ? (
          <p style={{ padding: 28, color: "var(--text-muted)", fontSize: 13, textAlign: "center" }}>
            No requests logged yet. Test a prompt in the Playground or send a request to <code className="mono">/v1/chat/completions</code>.
          </p>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Project</th>
                <th>Route</th>
                <th>Hops</th>
                <th style={{ textAlign: "right" }}>Latency</th>
                <th style={{ textAlign: "right" }}>Tokens</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((log) => (
                <tr key={log.id}>
                  <td className="tabular-nums" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    {timeAgo(log.createdAt)}
                  </td>
                  <td style={{ fontSize: 12.5 }}>{log.projectName ?? "Playground"}</td>
                  <td>
                    <div className="mono" style={{ fontSize: 12 }}>
                      {log.providerId}/{log.modelId}
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                      {log.qualityTier} · {log.loadLevel}
                    </div>
                  </td>
                  <td
                    className="tabular-nums"
                    style={{
                      fontSize: 12,
                      color: log.fallbackDepth > 0 ? "var(--gold-text)" : "var(--text-secondary)",
                    }}
                  >
                    {log.fallbackDepth === 0 ? "Primary" : `Fallback #${log.fallbackDepth}`}
                  </td>
                  <td className="tabular-nums" style={{ textAlign: "right", color: "var(--text-secondary)" }}>
                    {log.latencyMs}ms
                  </td>
                  <td className="tabular-nums" style={{ textAlign: "right", color: "var(--text-secondary)" }}>
                    {formatNumber(log.totalTokens)}
                  </td>
                  <td>
                    {log.success ? (
                      <span style={{ color: "var(--status-ok)", fontSize: 12.5 }}>Ok</span>
                    ) : (
                      <span
                        title={log.errorMessage ?? undefined}
                        style={{ color: "#f87171", fontSize: 12.5 }}
                      >
                        {log.errorCode ?? "Error"}
                      </span>
                    )}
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

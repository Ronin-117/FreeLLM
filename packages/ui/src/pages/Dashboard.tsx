import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  AuthError,
  type ProjectItem,
  type ProviderItem,
  type UsageSummary,
  api,
  formatNumber,
  formatTokens,
} from "../lib/api";

interface DashboardProps {
  onUnauth: () => void;
}

export function Dashboard({ onUnauth }: DashboardProps) {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [providers, setProviders] = useState<ProviderItem[]>([]);
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const [sumRes, provRes, projRes] = await Promise.all([
          api.usage.summary(),
          api.providers.list(),
          api.projects.list(),
        ]);
        if (cancelled) return;
        setSummary(sumRes.summary);
        setProviders(provRes.providers);
        setProjects(projRes.projects);
      } catch (err) {
        if (err instanceof AuthError) {
          onUnauth();
          return;
        }
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [onUnauth]);

  if (loading) {
    return <p style={{ color: "var(--text-muted)", fontSize: 13 }}>Loading router overview...</p>;
  }

  if (error) {
    return (
      <div className="panel" style={{ padding: 20, borderColor: "rgba(239, 68, 68, 0.35)" }}>
        <div style={{ color: "#f87171", fontWeight: 500, marginBottom: 4 }}>
          Failed to load overview
        </div>
        <div style={{ color: "var(--text-secondary)", fontSize: 13 }}>{error}</div>
      </div>
    );
  }

  const totalReq = summary?.totalRequests ?? 0;
  const successRate =
    totalReq > 0 ? Math.round(((summary?.successRequests ?? 0) / totalReq) * 100) : 100;
  const configuredProviders = providers.filter((p) => p.configured && p.enabled);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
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
            Router Overview
          </h1>
          <p style={{ margin: "6px 0 0", fontSize: 13.5, color: "var(--text-secondary)" }}>
            {configuredProviders.length} configured providers · {projects.length} project keys
          </p>
        </div>

        <div style={{ display: "flex", gap: 10 }}>
          <Link to="/providers" className="btn btn-ghost">
            Configure Providers
          </Link>
          <Link to="/projects" className="btn btn-primary">
            New Project Key
          </Link>
        </div>
      </div>

      {/* 4-column tabular KPI strip */}
      <div
        className="panel-gold-top"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
        }}
      >
        {[
          {
            label: "Total requests",
            value: formatNumber(totalReq),
            detail: `${successRate}% success rate`,
          },
          {
            label: "Fallback rescues",
            value: formatNumber(summary?.fallbackSaves ?? 0),
            detail: "Saved by failover chain",
          },
          {
            label: "Tokens routed",
            value: formatTokens(summary?.totalTokens ?? 0),
            detail: "Across all projects",
          },
          {
            label: "Average latency",
            value: `${summary?.avgLatencyMs ?? 0}ms`,
            detail: `${summary?.activeProviders ?? 0} active providers`,
          },
        ].map((kpi, idx) => (
          <div
            key={kpi.label}
            style={{
              padding: "18px 20px",
              borderLeft: idx > 0 ? "1px solid var(--border-subtle)" : undefined,
            }}
          >
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 8 }}>
              {kpi.label}
            </div>
            <div
              className="tabular-nums"
              style={{ fontSize: 24, fontWeight: 600, color: "var(--text-primary)" }}
            >
              {kpi.value}
            </div>
            <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 4 }}>
              {kpi.detail}
            </div>
          </div>
        ))}
      </div>

      {/* Provider readiness table */}
      <div className="panel" style={{ overflow: "hidden" }}>
        <div
          style={{
            padding: "14px 18px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <span style={{ fontSize: 14, fontWeight: 600 }}>Provider Pool Health</span>
          <Link to="/providers" style={{ fontSize: 12.5, color: "var(--gold-text)" }}>
            Edit keys
          </Link>
        </div>

        <table className="data-table">
          <thead>
            <tr>
              <th>Provider</th>
              <th>Free tier</th>
              <th>Status</th>
              <th style={{ textAlign: "right" }}>Requests</th>
              <th style={{ textAlign: "right" }}>Avg latency</th>
            </tr>
          </thead>
          <tbody>
            {providers.map((p) => {
              const statusText = !p.configured
                ? "Unconfigured"
                : !p.enabled
                  ? "Disabled"
                  : p.health.status === "open"
                    ? "Cooldown"
                    : "Healthy";

              const statusColor = !p.configured
                ? "var(--text-muted)"
                : !p.enabled
                  ? "var(--text-muted)"
                  : p.health.status === "open"
                    ? "var(--status-warn)"
                    : "var(--status-ok)";

              return (
                <tr key={p.id}>
                  <td>
                    <div style={{ fontWeight: 500 }}>{p.name}</div>
                    <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{p.tagline}</div>
                  </td>
                  <td style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                    {p.freeTierSummary}
                  </td>
                  <td style={{ color: statusColor, fontSize: 12.5, fontWeight: 500 }}>
                    {statusText}
                  </td>
                  <td className="tabular-nums" style={{ textAlign: "right", color: "var(--text-secondary)" }}>
                    {formatNumber(p.health.totalRequests)}
                  </td>
                  <td className="tabular-nums" style={{ textAlign: "right", color: "var(--text-secondary)" }}>
                    {p.health.avgLatencyMs > 0 ? `${p.health.avgLatencyMs}ms` : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Active Projects summary */}
      <div className="panel" style={{ overflow: "hidden" }}>
        <div
          style={{
            padding: "14px 18px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <span style={{ fontSize: 14, fontWeight: 600 }}>Project Policies</span>
          <Link to="/projects" style={{ fontSize: 12.5, color: "var(--gold-text)" }}>
            Manage projects
          </Link>
        </div>

        {projects.length === 0 ? (
          <div style={{ padding: "28px 20px", textAlign: "center" }}>
            <p style={{ margin: "0 0 12px", color: "var(--text-secondary)", fontSize: 13.5 }}>
              No project API keys created yet. Create a project to choose its Load & Quality routing policy.
            </p>
            <Link to="/projects" className="btn btn-primary">
              Create First Project
            </Link>
          </div>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Project</th>
                <th>Key prefix</th>
                <th>Policy</th>
                <th style={{ textAlign: "right" }}>Fallback chain</th>
                <th style={{ textAlign: "right" }}>Requests</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((proj) => (
                <tr key={proj.id}>
                  <td style={{ fontWeight: 500 }}>{proj.name}</td>
                  <td className="mono" style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                    {proj.keyPrefix}
                  </td>
                  <td style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                    {proj.qualityTier} quality · {proj.loadLevel} load
                  </td>
                  <td className="tabular-nums" style={{ textAlign: "right", color: "var(--gold-text)" }}>
                    {proj.chainLength ?? 0} steps
                  </td>
                  <td className="tabular-nums" style={{ textAlign: "right", color: "var(--text-secondary)" }}>
                    {formatNumber(proj.totalRequests)}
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

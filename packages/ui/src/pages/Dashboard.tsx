/**
 * packages/ui/src/pages/Dashboard.tsx
 */

import { useEffect, useState } from "react";
import { StatCard } from "../components/StatCard";
import { AuthError, type GatewayStatus, type UsageSummary, api } from "../lib/api";
import { formatNumber, formatTokens, formatUptime, successRate } from "../lib/utils";

interface DashboardProps {
  onUnauth: () => void;
}

export function Dashboard({ onUnauth }: DashboardProps) {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      try {
        const [sumRes, stRes] = await Promise.allSettled([api.usage.summary(), api.status()]);

        // Check for auth errors first
        if (sumRes.status === "rejected" && sumRes.reason instanceof AuthError) {
          onUnauth();
          return;
        }
        if (stRes.status === "rejected" && stRes.reason instanceof AuthError) {
          onUnauth();
          return;
        }

        if (sumRes.status === "fulfilled") setSummary(sumRes.value.summary);
        if (stRes.status === "fulfilled") setStatus(stRes.value);

        if (sumRes.status === "rejected" && stRes.status === "rejected") {
          setError(String(sumRes.reason));
        }
      } catch (e) {
        if (e instanceof AuthError) {
          onUnauth();
          return;
        }
        setError(String(e));
      } finally {
        setLoading(false);
      }
    }
    void load();
  }, [onUnauth]);

  if (loading) {
    return (
      <div
        style={{ display: "flex", alignItems: "center", gap: 10, color: "#606070", paddingTop: 40 }}
      >
        <div
          style={{
            width: 16,
            height: 16,
            borderRadius: "50%",
            border: "2px solid #606070",
            borderTopColor: "#7c6dfa",
            animation: "spin 0.8s linear infinite",
          }}
        />
        Loading...
        <style>{"@keyframes spin { to { transform: rotate(360deg); } }"}</style>
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ maxWidth: 500, paddingTop: 40 }}>
        <div
          style={{
            background: "#2a1010",
            border: "1px solid #ef444430",
            borderRadius: 8,
            padding: 20,
          }}
        >
          <div style={{ color: "#ef4444", fontWeight: 500, marginBottom: 8 }}>
            Could not load dashboard
          </div>
          <div style={{ color: "#a0a0b0", fontSize: 13 }}>{error}</div>
        </div>
      </div>
    );
  }

  const month = summary?.currentMonth;
  const rate = successRate(month?.totalRequests ?? 0, month?.successRequests ?? 0);

  return (
    <div style={{ maxWidth: 900 }}>
      <div style={{ marginBottom: 28 }}>
        <h1 style={{ fontSize: 22, fontWeight: 600, color: "#f0f0f5", margin: 0 }}>Dashboard</h1>
        <p style={{ fontSize: 13, color: "#606070", marginTop: 6 }}>
          {status ? (
            <>
              Uptime: <span style={{ color: "#a0a0b0" }}>{formatUptime(status.uptime)}</span>
              {" · "}
              Memory: <span style={{ color: "#a0a0b0" }}>{status.memoryMb} MB</span>
              {" · "}
              Providers:{" "}
              <span style={{ color: "#a0a0b0" }}>
                {status.providers.length > 0 ? status.providers.join(", ") : "none configured"}
              </span>
            </>
          ) : (
            "Gateway status unavailable"
          )}
        </p>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
          gap: 12,
          marginBottom: 28,
        }}
      >
        <StatCard
          label="Requests this month"
          value={formatNumber(month?.totalRequests ?? 0)}
          subtitle={`${rate}% success rate`}
          accent="#7c6dfa"
        />
        <StatCard
          label="Tokens used"
          value={formatTokens(month?.totalTokens ?? 0)}
          subtitle="this billing month"
          accent="#22c55e"
        />
        <StatCard
          label="Active credentials"
          value={summary?.activeCredentials ?? 0}
          subtitle={`of ${summary?.totalCredentials ?? 0} configured`}
          accent="#3b82f6"
        />
        <StatCard
          label="Failed requests"
          value={formatNumber((month?.totalRequests ?? 0) - (month?.successRequests ?? 0))}
          subtitle="this month"
          accent="#ef4444"
        />
      </div>

      <div
        style={{
          background: "#17171a",
          border: "1px solid #2a2a30",
          borderRadius: 8,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            padding: "14px 20px",
            borderBottom: "1px solid #2a2a30",
            fontSize: 13,
            fontWeight: 500,
            color: "#a0a0b0",
          }}
        >
          Provider breakdown — this month
        </div>
        {!summary || Object.keys(summary.byProvider).length === 0 ? (
          <div
            style={{ padding: "32px 20px", textAlign: "center", color: "#606070", fontSize: 13 }}
          >
            No usage yet. Go to <strong style={{ color: "#a0a0b0" }}>Providers</strong> to add your
            first API key, then test it in the{" "}
            <strong style={{ color: "#a0a0b0" }}>Playground</strong>.
          </div>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr
                style={{
                  fontSize: 11,
                  color: "#505060",
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                }}
              >
                {["Provider", "Requests", "Tokens", "Credentials"].map((h, i) => (
                  <th
                    key={h}
                    style={{
                      padding: "10px 20px",
                      textAlign: i === 0 ? "left" : "right",
                      fontWeight: 500,
                    }}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Object.entries(summary.byProvider).map(([provider, data]) => (
                <tr key={provider} style={{ borderTop: "1px solid #2a2a30" }}>
                  <td
                    style={{
                      padding: "12px 20px",
                      fontSize: 13,
                      color: "#e2e2e8",
                      fontWeight: 500,
                    }}
                  >
                    {provider}
                  </td>
                  <td
                    style={{
                      padding: "12px 20px",
                      fontSize: 13,
                      color: "#a0a0b0",
                      textAlign: "right",
                    }}
                  >
                    {formatNumber(data.requests)}
                  </td>
                  <td
                    style={{
                      padding: "12px 20px",
                      fontSize: 13,
                      color: "#a0a0b0",
                      textAlign: "right",
                    }}
                  >
                    {formatTokens(data.tokens)}
                  </td>
                  <td
                    style={{
                      padding: "12px 20px",
                      fontSize: 13,
                      color: "#a0a0b0",
                      textAlign: "right",
                    }}
                  >
                    {data.credentials}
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

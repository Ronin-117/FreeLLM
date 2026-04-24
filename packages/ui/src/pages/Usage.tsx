/**
 * packages/ui/src/pages/Usage.tsx
 */

import { useEffect, useState } from "react";
import { AuthError, type UsageEvent, api } from "../lib/api";
import { formatNumber, formatTokens, timeAgo } from "../lib/utils";

interface UsageProps {
  onUnauth: () => void;
}

export function Usage({ onUnauth }: UsageProps) {
  const [events, setEvents] = useState<UsageEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      try {
        const res = await api.usage.events(null, 100);
        setEvents(res.events);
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
    const interval = setInterval(() => void load(), 10_000);
    return () => clearInterval(interval);
  }, [onUnauth]);

  const totalTokens = events.reduce((s, e) => s + e.totalTokens, 0);
  const successCount = events.filter((e) => Boolean(e.success)).length;
  const errorCount = events.length - successCount;

  if (error) return <p style={{ color: "#ef4444" }}>Error: {error}</p>;

  return (
    <div style={{ maxWidth: 900 }}>
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          marginBottom: 24,
        }}
      >
        <h1 style={{ fontSize: 22, fontWeight: 600, color: "#f0f0f5", margin: 0 }}>Usage</h1>
        <span style={{ fontSize: 12, color: "#606070" }}>
          Auto-refreshes every 10s · Last 100 events
        </span>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(3, 1fr)",
          gap: 12,
          marginBottom: 24,
        }}
      >
        {[
          { label: "Total requests", value: formatNumber(events.length) },
          { label: "Tokens consumed", value: formatTokens(totalTokens) },
          {
            label: "Errors",
            value: String(errorCount),
            color: errorCount > 0 ? "#ef4444" : "#22c55e",
          },
        ].map((stat) => (
          <div
            key={stat.label}
            style={{
              background: "#17171a",
              border: "1px solid #2a2a30",
              borderRadius: 8,
              padding: "14px 18px",
            }}
          >
            <div
              style={{
                fontSize: 11,
                color: "#606070",
                marginBottom: 6,
                textTransform: "uppercase",
                letterSpacing: "0.05em",
              }}
            >
              {stat.label}
            </div>
            <div style={{ fontSize: 22, fontWeight: 600, color: stat.color ?? "#f0f0f5" }}>
              {stat.value}
            </div>
          </div>
        ))}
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
            padding: "12px 20px",
            borderBottom: "1px solid #2a2a30",
            fontSize: 13,
            fontWeight: 500,
            color: "#a0a0b0",
          }}
        >
          Request log
        </div>
        {loading && events.length === 0 ? (
          <p style={{ padding: 20, color: "#606070", fontSize: 13 }}>Loading...</p>
        ) : events.length === 0 ? (
          <p style={{ padding: 24, color: "#606070", fontSize: 13, textAlign: "center" }}>
            No requests yet. Use the Playground to make your first test request.
          </p>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr
                style={{
                  fontSize: 11,
                  color: "#606070",
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                }}
              >
                {["Time", "Model", "Tokens", "Latency", "Type", "Status"].map((h) => (
                  <th key={h} style={{ padding: "10px 16px", textAlign: "left", fontWeight: 500 }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={event.id} style={{ borderTop: "1px solid #1e1e26" }}>
                  <td style={{ padding: "10px 16px", fontSize: 12, color: "#606070" }}>
                    {timeAgo(event.createdAt)}
                  </td>
                  <td
                    style={{
                      padding: "10px 16px",
                      fontSize: 12,
                      color: "#e2e2e8",
                      fontFamily: "monospace",
                    }}
                  >
                    {event.modelId}
                  </td>
                  <td style={{ padding: "10px 16px", fontSize: 12, color: "#a0a0b0" }}>
                    {formatNumber(event.totalTokens)}
                  </td>
                  <td style={{ padding: "10px 16px", fontSize: 12, color: "#a0a0b0" }}>
                    {event.latencyMs}ms
                  </td>
                  <td style={{ padding: "10px 16px", fontSize: 12, color: "#606070" }}>
                    {event.streaming ? "stream" : "chat"}
                  </td>
                  <td style={{ padding: "10px 16px" }}>
                    {event.success ? (
                      <span style={{ color: "#22c55e", fontSize: 12 }}>✓ ok</span>
                    ) : (
                      <span style={{ color: "#ef4444", fontSize: 12 }}>
                        ✗ {event.errorCode ?? "error"}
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

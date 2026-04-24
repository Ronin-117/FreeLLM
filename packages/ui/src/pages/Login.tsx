/**
 * packages/ui/src/pages/Login.tsx
 *
 * Login page — shown when no API key is stored or the stored key is rejected.
 *
 * The user enters their GATEWAY_API_KEY (from their .env file).
 * We validate it by calling /admin/api/status — if it returns 200,
 * the key is correct and we store it. If 401, we show an error.
 */

import { useState } from "react";
import { auth } from "../lib/auth";

interface LoginProps {
  onLogin: () => void;
}

export function Login({ onLogin }: LoginProps) {
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!key.trim()) return;

    setLoading(true);
    setError(null);

    try {
      // Validate the key by hitting the status endpoint
      const res = await fetch("/admin/api/status", {
        headers: { Authorization: `Bearer ${key.trim()}` },
      });

      if (res.status === 401) {
        setError("Invalid API key. Check your GATEWAY_API_KEY in .env");
        return;
      }

      if (!res.ok) {
        setError(`Gateway error: HTTP ${res.status}. Is the gateway running?`);
        return;
      }

      // Key is valid — store it and continue
      auth.setKey(key.trim());
      onLogin();
    } catch (e) {
      setError(
        `Could not reach the gateway. Make sure it is running on port 8080.\n\n${String(e)}`,
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#0f0f11",
        padding: 24,
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 400,
          background: "#17171a",
          border: "1px solid #2a2a30",
          borderRadius: 12,
          padding: 32,
        }}
      >
        {/* Logo */}
        <div style={{ textAlign: "center", marginBottom: 28 }}>
          <div style={{ fontSize: 32, marginBottom: 8 }}>⊛</div>
          <h1 style={{ fontSize: 20, fontWeight: 600, color: "#f0f0f5", margin: 0 }}>
            LLM Gateway
          </h1>
          <p style={{ fontSize: 13, color: "#606070", marginTop: 6 }}>Admin Dashboard</p>
        </div>

        <form onSubmit={handleSubmit}>
          <div style={{ marginBottom: 16 }}>
            <label
              style={{
                display: "block",
                fontSize: 12,
                fontWeight: 500,
                color: "#a0a0b0",
                marginBottom: 6,
                textTransform: "uppercase",
                letterSpacing: "0.05em",
              }}
            >
              Gateway API Key
            </label>
            <input
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="Your GATEWAY_API_KEY from .env"
              style={{
                width: "100%",
                padding: "10px 14px",
                background: "#0f0f11",
                border: "1px solid",
                borderColor: error ? "#ef4444" : "#2a2a30",
                borderRadius: 8,
                color: "#e2e2e8",
                fontSize: 14,
                outline: "none",
                boxSizing: "border-box",
                fontFamily: "monospace",
              }}
            />
          </div>

          {error && (
            <div
              style={{
                background: "#2a1010",
                border: "1px solid #ef444430",
                borderRadius: 6,
                padding: "10px 14px",
                marginBottom: 16,
                fontSize: 12,
                color: "#ef4444",
                whiteSpace: "pre-wrap",
                lineHeight: 1.5,
              }}
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || !key.trim()}
            style={{
              width: "100%",
              padding: "11px",
              background: loading || !key.trim() ? "#404055" : "#7c6dfa",
              border: "none",
              borderRadius: 8,
              color: "#fff",
              fontSize: 14,
              fontWeight: 500,
              cursor: loading || !key.trim() ? "default" : "pointer",
              transition: "background 0.15s",
            }}
          >
            {loading ? "Connecting..." : "Sign in"}
          </button>
        </form>

        <div
          style={{
            marginTop: 24,
            padding: "14px 16px",
            background: "#0f0f11",
            borderRadius: 8,
            fontSize: 12,
            color: "#606070",
            lineHeight: 1.6,
          }}
        >
          <strong style={{ color: "#a0a0b0" }}>Where to find your key:</strong>
          <br />
          Open your <code style={{ color: "#7c6dfa" }}>.env</code> file and copy the value of{" "}
          <code style={{ color: "#7c6dfa" }}>GATEWAY_API_KEY</code>.
          <br />
          <br />
          Make sure the gateway is running:
          <br />
          <code style={{ color: "#7c6dfa" }}>bun run dev</code>
        </div>
      </div>
    </div>
  );
}

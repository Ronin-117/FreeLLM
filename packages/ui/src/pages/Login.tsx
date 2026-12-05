import { useState } from "react";
import { api } from "../lib/api";

interface LoginProps {
  appName: string;
  needsSetup: boolean;
  onAuthenticated: (user: { id: string; username: string }) => void;
}

export function Login({ appName, needsSetup, onAuthenticated }: LoginProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (needsSetup && password !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }

    setLoading(true);
    try {
      const res = needsSetup
        ? await api.auth.setup(username.trim(), password)
        : await api.auth.login(username.trim(), password);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
        padding: 24,
        background: "var(--bg-canvas)",
      }}
    >
      <div
        className="panel-gold-top"
        style={{
          width: "100%",
          maxWidth: 400,
          padding: 32,
        }}
      >
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 12, color: "var(--gold-text)", marginBottom: 6 }}>
            {needsSetup ? "Initial Workspace Setup" : "Workspace Access"}
          </div>
          <h1
            style={{
              margin: 0,
              fontSize: 22,
              fontWeight: 600,
              letterSpacing: "-0.02em",
              color: "var(--text-primary)",
            }}
          >
            {appName}
          </h1>
          <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--text-secondary)" }}>
            {needsSetup
              ? "Create your local administrator account to configure providers and project API keys."
              : "Sign in to manage providers, project routing policies, and usage logs."}
          </p>
        </div>

        <hr className="hairline-gold" style={{ marginBottom: 22 }} />

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div>
            <label htmlFor="auth-username" className="field-label">
              Username
            </label>
            <input
              id="auth-username"
              type="text"
              autoComplete="username"
              required
              minLength={2}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. admin"
              className="field-input"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="field-label">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              autoComplete={needsSetup ? "new-password" : "current-password"}
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={needsSetup ? "Minimum 8 characters" : "Enter your password"}
              className="field-input"
            />
          </div>

          {needsSetup && (
            <div>
              <label htmlFor="auth-confirm" className="field-label">
                Confirm password
              </label>
              <input
                id="auth-confirm"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                className="field-input"
              />
            </div>
          )}

          {error && (
            <div
              style={{
                padding: "10px 12px",
                borderRadius: 6,
                border: "1px solid rgba(239, 68, 68, 0.35)",
                background: "rgba(239, 68, 68, 0.08)",
                color: "#fca5a5",
                fontSize: 12.5,
              }}
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="btn btn-primary"
            style={{ width: "100%", marginTop: 4, padding: "10px 16px" }}
          >
            {loading
              ? needsSetup
                ? "Creating account..."
                : "Signing in..."
              : needsSetup
                ? "Create Account & Continue"
                : "Sign In"}
          </button>
        </form>
      </div>
    </div>
  );
}

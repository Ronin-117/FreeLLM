/**
 * packages/ui/src/pages/Providers.tsx
 */

import { useCallback, useEffect, useState } from "react";
import { CircuitBadge, EnabledBadge } from "../components/Badge";
import { AuthError, type Credential, type Provider, api } from "../lib/api";
import { formatNumber, timeAgo } from "../lib/utils";

interface ProvidersProps {
  onUnauth: () => void;
}

export function Providers({ onUnauth }: ProvidersProps) {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [addLabel, setAddLabel] = useState("");
  const [addKey, setAddKey] = useState("");
  const [addBaseUrl, setAddBaseUrl] = useState("http://localhost:11434");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  function handleAuthError(e: unknown) {
    if (e instanceof AuthError) {
      onUnauth();
      return true;
    }
    return false;
  }

  const loadProviders = useCallback(async () => {
    try {
      const res = await api.providers.list();
      setProviders(res.providers);
      if (!selected && res.providers[0]) setSelected(res.providers[0].id);
    } catch (e) {
      if (!handleAuthError(e)) setError(String(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  const loadCredentials = useCallback(async () => {
    if (!selected) return;
    try {
      const res = await api.providers.credentials.list(selected);
      setCredentials(res.credentials);
    } catch (e) {
      handleAuthError(e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  useEffect(() => {
    void loadProviders();
  }, [loadProviders]);
  useEffect(() => {
    void loadCredentials();
  }, [loadCredentials]);

  async function handleAdd() {
    if (!selected || !addLabel) return;
    setAdding(true);
    setAddError(null);
    try {
      await api.providers.credentials.add(selected, {
        label: addLabel,
        apiKey: selected !== "ollama" ? addKey : undefined,
        baseUrl: selected === "ollama" ? addBaseUrl : undefined,
      });
      setAddLabel("");
      setAddKey("");
      setShowAdd(false);
      void loadCredentials();
    } catch (e) {
      if (!handleAuthError(e)) setAddError(String(e));
    } finally {
      setAdding(false);
    }
  }

  async function handleRemove(credId: string) {
    if (!selected || !confirm("Remove this credential?")) return;
    try {
      await api.providers.credentials.remove(selected, credId);
      void loadCredentials();
    } catch (e) {
      handleAuthError(e);
    }
  }

  async function handleResetBreaker(credId: string) {
    if (!selected) return;
    try {
      await api.providers.credentials.resetBreaker(selected, credId);
      void loadCredentials();
    } catch (e) {
      handleAuthError(e);
    }
  }

  async function handleToggle(cred: Credential) {
    if (!selected) return;
    try {
      await api.providers.credentials.update(selected, cred.id, { enabled: !cred.enabled });
      void loadCredentials();
    } catch (e) {
      handleAuthError(e);
    }
  }

  if (loading) return <p style={{ color: "#606070" }}>Loading...</p>;
  if (error) return <p style={{ color: "#ef4444" }}>Error: {error}</p>;

  const selectedProvider = providers.find((p) => p.id === selected);

  return (
    <div style={{ maxWidth: 900 }}>
      <h1 style={{ fontSize: 22, fontWeight: 600, color: "#f0f0f5", margin: "0 0 24px" }}>
        Providers
      </h1>

      <div style={{ display: "flex", gap: 4, marginBottom: 24, flexWrap: "wrap" }}>
        {providers.map((p) => (
          <button
            key={p.id}
            onClick={() => setSelected(p.id)}
            style={{
              padding: "7px 16px",
              borderRadius: 6,
              border: "1px solid",
              borderColor: selected === p.id ? "#7c6dfa" : "#2a2a30",
              background: selected === p.id ? "#252535" : "transparent",
              color: selected === p.id ? "#a89af9" : "#909090",
              fontSize: 13,
              cursor: "pointer",
            }}
          >
            {p.name}{" "}
            <span style={{ fontSize: 11, opacity: 0.7 }}>
              ({p.enabledCredentialCount}/{p.credentialCount})
            </span>
          </button>
        ))}
      </div>

      {selected && (
        <div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 16,
            }}
          >
            <div>
              <div style={{ fontSize: 15, fontWeight: 600, color: "#f0f0f5" }}>
                {selectedProvider?.name}
              </div>
              <div
                style={{
                  fontSize: 12,
                  color: selectedProvider?.hasHealthyCredentials ? "#22c55e" : "#f59e0b",
                  marginTop: 2,
                }}
              >
                {selectedProvider?.hasHealthyCredentials
                  ? "✓ Healthy credentials available"
                  : "⚠ No healthy credentials"}
              </div>
            </div>
            <button
              onClick={() => setShowAdd((v) => !v)}
              style={{
                padding: "7px 16px",
                borderRadius: 6,
                background: "#7c6dfa",
                border: "none",
                color: "#fff",
                fontSize: 13,
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              + Add credential
            </button>
          </div>

          {showAdd && (
            <div
              style={{
                background: "#1e1e26",
                border: "1px solid #2a2a30",
                borderRadius: 8,
                padding: 16,
                marginBottom: 16,
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 500, color: "#e2e2e8", marginBottom: 12 }}>
                Add credential
              </div>
              {addError && (
                <p style={{ color: "#ef4444", fontSize: 12, marginBottom: 10 }}>{addError}</p>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <input
                  placeholder="Label (e.g. Personal key 1)"
                  value={addLabel}
                  onChange={(e) => setAddLabel(e.target.value)}
                  style={inputStyle}
                />
                {selected === "ollama" ? (
                  <input
                    placeholder="Base URL"
                    value={addBaseUrl}
                    onChange={(e) => setAddBaseUrl(e.target.value)}
                    style={inputStyle}
                  />
                ) : (
                  <input
                    placeholder="API Key"
                    type="password"
                    value={addKey}
                    onChange={(e) => setAddKey(e.target.value)}
                    style={inputStyle}
                  />
                )}
                <div style={{ display: "flex", gap: 8 }}>
                  <button onClick={handleAdd} disabled={adding} style={primaryBtnStyle}>
                    {adding ? "Adding..." : "Add"}
                  </button>
                  <button onClick={() => setShowAdd(false)} style={secondaryBtnStyle}>
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          )}

          {credentials.length === 0 ? (
            <div
              style={{
                background: "#17171a",
                border: "1px solid #2a2a30",
                borderRadius: 8,
                padding: 32,
                textAlign: "center",
                color: "#606070",
                fontSize: 13,
              }}
            >
              No credentials yet. Click "+ Add credential" to add your first API key.
            </div>
          ) : (
            <div
              style={{
                background: "#17171a",
                border: "1px solid #2a2a30",
                borderRadius: 8,
                overflow: "hidden",
              }}
            >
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
                    {[
                      "Label",
                      "Status",
                      "Requests",
                      "Avg latency",
                      "Tokens",
                      "Last success",
                      "Actions",
                    ].map((h) => (
                      <th
                        key={h}
                        style={{ padding: "10px 16px", textAlign: "left", fontWeight: 500 }}
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {credentials.map((cred) => (
                    <tr key={cred.id} style={{ borderTop: "1px solid #2a2a30" }}>
                      <td style={{ padding: "12px 16px" }}>
                        <div style={{ fontSize: 13, fontWeight: 500, color: "#e2e2e8" }}>
                          {cred.label}
                        </div>
                        <div style={{ fontSize: 11, color: "#505060", marginTop: 2 }}>
                          {cred.activeRequests > 0 ? `${cred.activeRequests} active` : "idle"}
                        </div>
                      </td>
                      <td style={{ padding: "12px 16px" }}>
                        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                          <CircuitBadge status={cred.circuitStatus} />
                          <EnabledBadge enabled={cred.enabled} />
                        </div>
                      </td>
                      <td style={{ padding: "12px 16px", fontSize: 13, color: "#a0a0b0" }}>
                        {formatNumber(cred.totalRequests)}
                        {cred.totalErrors > 0 && (
                          <span style={{ color: "#ef4444", marginLeft: 4 }}>
                            ({cred.totalErrors} err)
                          </span>
                        )}
                      </td>
                      <td style={{ padding: "12px 16px", fontSize: 13, color: "#a0a0b0" }}>
                        {cred.avgLatencyMs > 0 ? `${cred.avgLatencyMs}ms` : "—"}
                      </td>
                      <td style={{ padding: "12px 16px", fontSize: 13, color: "#a0a0b0" }}>
                        {formatNumber(cred.tokensThisWindow)}
                      </td>
                      <td style={{ padding: "12px 16px", fontSize: 12, color: "#606070" }}>
                        {timeAgo(cred.lastSuccessAt)}
                      </td>
                      <td style={{ padding: "12px 16px" }}>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button onClick={() => handleToggle(cred)} style={smallBtnStyle}>
                            {cred.enabled ? "Disable" : "Enable"}
                          </button>
                          {cred.circuitStatus !== "closed" && (
                            <button
                              onClick={() => handleResetBreaker(cred.id)}
                              style={{
                                ...smallBtnStyle,
                                color: "#f59e0b",
                                borderColor: "#f59e0b40",
                              }}
                            >
                              Reset
                            </button>
                          )}
                          <button
                            onClick={() => handleRemove(cred.id)}
                            style={{ ...smallBtnStyle, color: "#ef4444", borderColor: "#ef444430" }}
                          >
                            Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  width: "100%",
  padding: "8px 12px",
  background: "#0f0f11",
  border: "1px solid #2a2a30",
  borderRadius: 6,
  color: "#e2e2e8",
  fontSize: 13,
  outline: "none",
  boxSizing: "border-box",
};
const primaryBtnStyle: React.CSSProperties = {
  padding: "7px 16px",
  background: "#7c6dfa",
  border: "none",
  borderRadius: 6,
  color: "#fff",
  fontSize: 13,
  fontWeight: 500,
  cursor: "pointer",
};
const secondaryBtnStyle: React.CSSProperties = {
  padding: "7px 16px",
  background: "transparent",
  border: "1px solid #2a2a30",
  borderRadius: 6,
  color: "#909090",
  fontSize: 13,
  cursor: "pointer",
};
const smallBtnStyle: React.CSSProperties = {
  padding: "4px 10px",
  background: "transparent",
  border: "1px solid #2a2a30",
  borderRadius: 5,
  color: "#909090",
  fontSize: 11,
  cursor: "pointer",
};

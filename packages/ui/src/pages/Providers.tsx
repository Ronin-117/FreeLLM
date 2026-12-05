import { useCallback, useEffect, useState } from "react";
import { AuthError, type ProviderItem, api } from "../lib/api";

interface ProvidersProps {
  onUnauth: () => void;
}

export function Providers({ onUnauth }: ProvidersProps) {
  const [providers, setProviders] = useState<ProviderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [urlInputs, setUrlInputs] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Record<string, { ok: boolean; text: string }>>({});

  const load = useCallback(async () => {
    try {
      const res = await api.providers.list();
      setProviders(res.providers);
      setUrlInputs((prev) => {
        const next = { ...prev };
        for (const p of res.providers) {
          if (p.id === "ollama" && next[p.id] === undefined) {
            next[p.id] = p.baseUrl;
          }
        }
        return next;
      });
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
    void load();
  }, [load]);

  async function handleSave(p: ProviderItem) {
    setBusyId(p.id);
    try {
      const payload: { apiKey?: string; baseUrl?: string } = {};
      if (p.requiresKey) {
        const val = inputs[p.id]?.trim();
        if (!val) {
          setFeedback((prev) => ({ ...prev, [p.id]: { ok: false, text: "Enter an API key first" } }));
          return;
        }
        payload.apiKey = val;
      } else {
        payload.baseUrl = urlInputs[p.id]?.trim() || p.defaultBaseUrl;
      }

      await api.providers.save(p.id, payload);
      setInputs((prev) => ({ ...prev, [p.id]: "" }));
      setFeedback((prev) => ({ ...prev, [p.id]: { ok: true, text: "Saved" } }));
      await load();
    } catch (err) {
      if (err instanceof AuthError) {
        onUnauth();
        return;
      }
      setFeedback((prev) => ({
        ...prev,
        [p.id]: { ok: false, text: err instanceof Error ? err.message : String(err) },
      }));
    } finally {
      setBusyId(null);
    }
  }

  async function handleTest(p: ProviderItem) {
    setBusyId(p.id);
    try {
      const res = await api.providers.test(p.id, {
        apiKey: inputs[p.id]?.trim() || undefined,
        baseUrl: p.id === "ollama" ? urlInputs[p.id]?.trim() : undefined,
      });
      setFeedback((prev) => ({
        ...prev,
        [p.id]: res.ok
          ? { ok: true, text: `Verified (${res.latencyMs}ms · ${res.modelCount ?? 0} models)` }
          : { ok: false, text: res.error ?? "Verification failed" },
      }));
      await load();
    } catch (err) {
      if (err instanceof AuthError) {
        onUnauth();
        return;
      }
      setFeedback((prev) => ({
        ...prev,
        [p.id]: { ok: false, text: err instanceof Error ? err.message : String(err) },
      }));
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggle(p: ProviderItem) {
    setBusyId(p.id);
    try {
      await api.providers.save(p.id, { enabled: !p.enabled });
      await load();
    } catch (err) {
      if (err instanceof AuthError) {
        onUnauth();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleClear(p: ProviderItem) {
    setBusyId(p.id);
    try {
      await api.providers.clearKey(p.id);
      setFeedback((prev) => ({ ...prev, [p.id]: { ok: true, text: "Key cleared" } }));
      await load();
    } catch (err) {
      if (err instanceof AuthError) {
        onUnauth();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleResetBreaker(p: ProviderItem) {
    setBusyId(p.id);
    try {
      await api.providers.resetBreaker(p.id);
      await load();
    } catch (err) {
      if (err instanceof AuthError) {
        onUnauth();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  if (loading) {
    return <p style={{ color: "var(--text-muted)", fontSize: 13 }}>Loading providers...</p>;
  }

  if (error) {
    return <p style={{ color: "#f87171", fontSize: 13 }}>{error}</p>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em" }}>
          Free-Tier Providers
        </h1>
        <p style={{ margin: "6px 0 0", fontSize: 13.5, color: "var(--text-secondary)" }}>
          One API key per provider — no multi-account rotation risk. Providers listed below offer free tiers without credit card details.
        </p>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {providers.map((p) => {
          const fb = feedback[p.id];
          const isBusy = busyId === p.id;
          const isBreakerOpen = p.health.status === "open";

          return (
            <div
              key={p.id}
              className="panel"
              style={{
                padding: 20,
                borderColor: p.configured && p.enabled ? "var(--gold-line)" : "var(--border-subtle)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: 16,
                  flexWrap: "wrap",
                }}
              >
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ fontSize: 15, fontWeight: 600 }}>{p.name}</span>
                    <span style={{ fontSize: 12, color: "var(--text-muted)" }}>·</span>
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 500,
                        color: !p.configured
                          ? "var(--text-muted)"
                          : !p.enabled
                            ? "var(--text-muted)"
                            : isBreakerOpen
                              ? "var(--status-warn)"
                              : "var(--status-ok)",
                      }}
                    >
                      {!p.configured
                        ? "Not configured"
                        : !p.enabled
                          ? "Disabled"
                          : isBreakerOpen
                            ? "Cooldown active"
                            : "Ready"}
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--text-secondary)", marginTop: 4 }}>
                    {p.freeTierSummary}
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <a
                    href={p.consoleUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-ghost"
                    style={{ padding: "5px 10px", fontSize: 12 }}
                  >
                    Get key
                  </a>
                  {isBreakerOpen && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ padding: "5px 10px", fontSize: 12, color: "var(--status-warn)" }}
                      disabled={isBusy}
                      onClick={() => void handleResetBreaker(p)}
                    >
                      Reset breaker
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ padding: "5px 10px", fontSize: 12 }}
                    disabled={isBusy}
                    onClick={() => void handleToggle(p)}
                  >
                    {p.enabled ? "Disable" : "Enable"}
                  </button>
                </div>
              </div>

              <div
                style={{
                  marginTop: 14,
                  display: "flex",
                  gap: 8,
                  alignItems: "center",
                  flexWrap: "wrap",
                }}
              >
                {p.requiresKey ? (
                  <input
                    type="password"
                    aria-label={`${p.name} API key`}
                    value={inputs[p.id] ?? ""}
                    onChange={(e) => setInputs((prev) => ({ ...prev, [p.id]: e.target.value }))}
                    placeholder={
                      p.keyHint
                        ? `Saved key: ${p.keyHint} (paste new key to replace)`
                        : `Paste your ${p.name} API key`
                    }
                    className="field-input mono"
                    style={{ flex: 1, minWidth: 240, fontSize: 12.5 }}
                  />
                ) : (
                  <input
                    type="url"
                    aria-label={`${p.name} Base URL`}
                    value={urlInputs[p.id] ?? p.baseUrl}
                    onChange={(e) => setUrlInputs((prev) => ({ ...prev, [p.id]: e.target.value }))}
                    placeholder={p.defaultBaseUrl}
                    className="field-input mono"
                    style={{ flex: 1, minWidth: 240, fontSize: 12.5 }}
                  />
                )}

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleSave(p)}
                  className="btn btn-primary"
                >
                  Save
                </button>
                <button
                  type="button"
                  disabled={isBusy || (!p.configured && !inputs[p.id])}
                  onClick={() => void handleTest(p)}
                  className="btn btn-ghost"
                >
                  Test
                </button>
                {p.requiresKey && p.configured && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleClear(p)}
                    className="btn btn-danger"
                  >
                    Clear
                  </button>
                )}
              </div>

              {/* Tier model summary + feedback */}
              <div
                style={{
                  marginTop: 12,
                  paddingTop: 10,
                  borderTop: "1px solid rgba(255, 255, 255, 0.05)",
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 12,
                  flexWrap: "wrap",
                  fontSize: 12,
                  color: "var(--text-muted)",
                }}
              >
                <div className="mono">
                  High: {p.modelsByQuality.high[0]} · Balanced: {p.modelsByQuality.balanced[0]} · Fast:{" "}
                  {p.modelsByQuality.fast[0]}
                </div>
                {fb && (
                  <div style={{ color: fb.ok ? "var(--status-ok)" : "#f87171" }}>{fb.text}</div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

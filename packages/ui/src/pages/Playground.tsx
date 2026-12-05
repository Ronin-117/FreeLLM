import { useEffect, useRef, useState } from "react";
import { AuthError, type LoadLevel, type ProjectItem, type QualityTier, api } from "../lib/api";

interface PlaygroundProps {
  onUnauth: () => void;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  routeNote?: string;
}

export function Playground({ onUnauth }: PlaygroundProps) {
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [qualityTier, setQualityTier] = useState<QualityTier>("high");
  const [loadLevel, setLoadLevel] = useState<LoadLevel>("high");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.projects
      .list()
      .then((res) => {
        setProjects(res.projects);
        const first = res.projects[0];
        if (first) {
          setSelectedProjectId(first.id);
          setQualityTier(first.qualityTier);
          setLoadLevel(first.loadLevel);
        }
      })
      .catch((err) => {
        if (err instanceof AuthError) onUnauth();
      });
  }, [onUnauth]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  function onProjectChange(id: string) {
    setSelectedProjectId(id);
    const match = projects.find((p) => p.id === id);
    if (match) {
      setQualityTier(match.qualityTier);
      setLoadLevel(match.loadLevel);
    }
  }

  async function send() {
    if (!input.trim() || streaming) return;
    setError(null);

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: input.trim(),
    };
    const assistantId = `a-${Date.now()}`;
    const nextHistory = [...messages, userMsg];

    setMessages([...nextHistory, { id: assistantId, role: "assistant", content: "" }]);
    setInput("");
    setStreaming(true);

    try {
      const res = await fetch("/api/playground/chat", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "XMLHttpRequest",
        },
        body: JSON.stringify({
          projectId: selectedProjectId || undefined,
          qualityTier,
          loadLevel,
          model: "auto",
          stream: true,
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
        }),
      });

      if (res.status === 401) {
        onUnauth();
        return;
      }

      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(errBody.error?.message ?? `HTTP ${res.status}`);
      }

      if (!res.body) throw new Error("Empty response stream");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const payload = line.slice(6).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const parsed = JSON.parse(payload) as {
              router_meta?: {
                providerName: string;
                modelId: string;
                fallbackDepth: number;
              };
              choices?: Array<{ delta?: { content?: string } }>;
              error?: { message?: string };
            };

            if (parsed.error?.message) {
              throw new Error(parsed.error.message);
            }

            if (parsed.router_meta) {
              const meta = parsed.router_meta;
              const hopText = meta.fallbackDepth === 0 ? "primary" : `fallback #${meta.fallbackDepth}`;
              const note = `${meta.providerName} · ${meta.modelId} · ${hopText}`;
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, routeNote: note } : m)),
              );
              continue;
            }

            const delta = parsed.choices?.[0]?.delta?.content ?? "";
            if (delta) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, content: m.content + delta } : m,
                ),
              );
            }
          } catch (chunkErr) {
            if (chunkErr instanceof Error && chunkErr.message !== "Unexpected token") {
              setError(chunkErr.message);
            }
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setMessages((prev) => prev.filter((m) => m.id !== assistantId || m.content.length > 0));
    } finally {
      setStreaming(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 920 }}>
      <div
        style={{
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em" }}>
            Live Playground
          </h1>
          <p style={{ margin: "6px 0 0", fontSize: 13.5, color: "var(--text-secondary)" }}>
            Test routing across configured free-tier providers and inspect fallback hops in real time.
          </p>
        </div>
        <button type="button" className="btn btn-ghost" onClick={() => setMessages([])}>
          Clear thread
        </button>
      </div>

      {/* Routing policy bar */}
      <div
        className="panel"
        style={{
          padding: 14,
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
          gap: 12,
        }}
      >
        <div>
          <label htmlFor="pg-project" className="field-label">
            Project profile
          </label>
          <select
            id="pg-project"
            value={selectedProjectId}
            onChange={(e) => onProjectChange(e.target.value)}
            className="field-select"
          >
            <option value="">Ad-hoc policy</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="pg-quality" className="field-label">
            Quality tier
          </label>
          <select
            id="pg-quality"
            value={qualityTier}
            onChange={(e) => setQualityTier(e.target.value as QualityTier)}
            className="field-select"
          >
            <option value="high">High (Strict accurate)</option>
            <option value="balanced">Balanced</option>
            <option value="fast">Fast (Low latency)</option>
          </select>
        </div>

        <div>
          <label htmlFor="pg-load" className="field-label">
            Load / fallback depth
          </label>
          <select
            id="pg-load"
            value={loadLevel}
            onChange={(e) => setLoadLevel(e.target.value as LoadLevel)}
            className="field-select"
          >
            <option value="low">Low (2 steps)</option>
            <option value="medium">Medium (4 steps)</option>
            <option value="high">High (12 steps)</option>
          </select>
        </div>
      </div>

      {/* Conversation thread */}
      <div
        className="panel"
        style={{
          minHeight: 320,
          maxHeight: "calc(100vh - 410px)",
          overflowY: "auto",
          padding: 20,
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        {messages.length === 0 && (
          <div style={{ margin: "auto", textAlign: "center", color: "var(--text-muted)", fontSize: 13 }}>
            Send a prompt below to watch the router select and execute the highest-priority healthy model.
          </div>
        )}

        {messages.map((msg) => (
          <div
            key={msg.id}
            style={{
              alignSelf: msg.role === "user" ? "flex-end" : "flex-start",
              maxWidth: "82%",
            }}
          >
            <div
              style={{
                fontSize: 11.5,
                color: msg.routeNote ? "var(--gold-text)" : "var(--text-muted)",
                marginBottom: 4,
                textAlign: msg.role === "user" ? "right" : "left",
              }}
            >
              {msg.role === "user" ? "You" : msg.routeNote ?? "Router"}
            </div>
            <div
              style={{
                padding: "10px 14px",
                borderRadius: 8,
                background: msg.role === "user" ? "var(--bg-elevated)" : "var(--bg-input)",
                border: `1px solid ${msg.role === "user" ? "var(--gold-line)" : "var(--border-subtle)"}`,
                color: "var(--text-primary)",
                fontSize: 13.5,
                lineHeight: 1.6,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {msg.content || "..."}
            </div>
          </div>
        ))}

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
        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <div style={{ display: "flex", gap: 10 }}>
        <textarea
          rows={2}
          value={input}
          disabled={streaming}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder="Ask anything... (Enter to send, Shift+Enter for newline)"
          className="field-input"
          style={{ flex: 1, resize: "none" }}
        />
        <button
          type="button"
          disabled={streaming || !input.trim()}
          onClick={() => void send()}
          className="btn btn-primary"
          style={{ minWidth: 96 }}
        >
          {streaming ? "Routing..." : "Send"}
        </button>
      </div>
    </div>
  );
}

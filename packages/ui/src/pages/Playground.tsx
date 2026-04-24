/**
 * packages/ui/src/pages/Playground.tsx
 *
 * Live playground — fetches the model list dynamically from /v1/models.
 * Models are discovered live from each provider so the list is always current.
 */

import { useEffect, useRef, useState } from "react";
import { auth } from "../lib/auth";

interface Message {
  role: "user" | "assistant";
  content: string;
}

// Friendly labels for well-known aliases shown at the top of the list
const PINNED_ALIASES = [
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash  (fast, free)" },
  { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro  (smart, free)" },
  { id: "gpt-4o", label: "gpt-4o  → Gemini 2.5 Flash (alias)" },
  { id: "gpt-4o-mini", label: "gpt-4o-mini  → Gemini 2.5 Flash-Lite (alias)" },
  { id: "fast", label: "fast  (auto cross-provider)" },
  { id: "smart", label: "smart  (auto cross-provider)" },
  { id: "reasoning", label: "reasoning  (DeepSeek R1 / Gemini 2.5 Pro)" },
];

export function Playground() {
  const [models, setModels] = useState<string[]>(PINNED_ALIASES.map((a) => a.id));
  const [selectedModel, setSelectedModel] = useState(PINNED_ALIASES[0]?.id ?? "gemini-2.5-flash");
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modelsLoading, setModelsLoading] = useState(true);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Fetch the live model list from the gateway
  useEffect(() => {
    const apiKey = auth.getKey();
    if (!apiKey) return;

    fetch("/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
    })
      .then((r) => r.json())
      .then((data: any) => {
        const liveIds: string[] = (data?.data ?? []).map((m: any) => m.id as string);
        // Pinned aliases first, then any additional discovered models
        const pinned = PINNED_ALIASES.map((a) => a.id);
        const extras = liveIds.filter((id) => !pinned.includes(id));
        setModels([...pinned, ...extras]);
      })
      .catch(() => {
        /* keep pinned list */
      })
      .finally(() => setModelsLoading(false));
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  function labelFor(id: string): string {
    return PINNED_ALIASES.find((a) => a.id === id)?.label ?? id;
  }

  async function send() {
    if (!input.trim() || streaming) return;
    const apiKey = auth.getKey();
    if (!apiKey) {
      setError("Not logged in — please refresh");
      return;
    }

    setError(null);
    const userMsg: Message = { role: "user", content: input.trim() };
    const newMessages = [...messages, userMsg];
    setMessages([...newMessages, { role: "assistant", content: "" }]);
    setInput("");
    setStreaming(true);

    try {
      const response = await fetch("/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ model: selectedModel, messages: newMessages, stream: true }),
      });

      if (response.status === 401) {
        setError("API key rejected. Sign out and sign in again.");
        setMessages((prev) => prev.filter((m) => !(m.role === "assistant" && m.content === "")));
        return;
      }

      if (!response.ok) {
        const err = (await response
          .json()
          .catch(() => ({ error: { message: `HTTP ${response.status}` } }))) as any;
        throw new Error(err?.error?.message ?? `HTTP ${response.status}`);
      }

      if (!response.body) throw new Error("No response body");

      const reader = response.body.getReader();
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
          const jsonStr = line.slice(6).trim();
          if (!jsonStr || jsonStr === "[DONE]") continue;
          try {
            const chunk = JSON.parse(jsonStr);
            const delta: string = chunk?.choices?.[0]?.delta?.content ?? "";
            if (delta) {
              setMessages((prev) => {
                const last = prev[prev.length - 1];
                if (!last || last.role !== "assistant") return prev;
                return [...prev.slice(0, -1), { role: "assistant", content: last.content + delta }];
              });
            }
          } catch {
            /* skip bad chunk */
          }
        }
      }
    } catch (e) {
      setError(String(e));
      setMessages((prev) => prev.filter((m) => !(m.role === "assistant" && m.content === "")));
    } finally {
      setStreaming(false);
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }

  return (
    <div style={{ maxWidth: 800, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <h1 style={{ fontSize: 22, fontWeight: 600, color: "#f0f0f5", margin: 0 }}>Playground</h1>
        <span style={{ fontSize: 12, color: "#606070" }}>
          Enter to send · Shift+Enter for newline
        </span>
      </div>

      {/* Model selector */}
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <div style={{ flex: 1 }}>
          <select
            value={selectedModel}
            onChange={(e) => setSelectedModel(e.target.value)}
            disabled={modelsLoading}
            style={{
              width: "100%",
              padding: "8px 12px",
              background: "#17171a",
              border: "1px solid #2a2a30",
              borderRadius: 6,
              color: "#e2e2e8",
              fontSize: 13,
              cursor: "pointer",
            }}
          >
            {/* Pinned with friendly labels */}
            <optgroup label="── Aliases (auto cross-provider fallback) ──">
              {PINNED_ALIASES.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </optgroup>
            {/* Additional discovered models */}
            {models.filter((m) => !PINNED_ALIASES.find((a) => a.id === m)).length > 0 && (
              <optgroup label="── Discovered models ──">
                {models
                  .filter((m) => !PINNED_ALIASES.find((a) => a.id === m))
                  .map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
              </optgroup>
            )}
          </select>
        </div>
        <button onClick={() => setMessages([])} style={secondaryBtnStyle}>
          Clear
        </button>
      </div>

      {/* Cross-provider fallback hint */}
      <div
        style={{
          fontSize: 12,
          color: "#505060",
          background: "#17171a",
          border: "1px solid #2a2a30",
          borderRadius: 6,
          padding: "8px 12px",
        }}
      >
        💡 Aliases like <code style={{ color: "#7c6dfa" }}>fast</code>,{" "}
        <code style={{ color: "#7c6dfa" }}>gpt-4o</code> automatically fall back to the next
        provider if one is rate-limited or down.
      </div>

      {/* Messages */}
      <div
        style={{
          minHeight: 280,
          maxHeight: "calc(100vh - 380px)",
          overflowY: "auto",
          background: "#17171a",
          border: "1px solid #2a2a30",
          borderRadius: 8,
          padding: 16,
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        {messages.length === 0 && (
          <p style={{ color: "#505060", fontSize: 13, textAlign: "center", margin: "40px 0" }}>
            Type a message below to test your gateway
          </p>
        )}
        {messages.map((msg, i) => (
          <div
            key={i}
            style={{ alignSelf: msg.role === "user" ? "flex-end" : "flex-start", maxWidth: "82%" }}
          >
            <div
              style={{
                fontSize: 11,
                color: "#606070",
                marginBottom: 4,
                textAlign: msg.role === "user" ? "right" : "left",
              }}
            >
              {msg.role === "user" ? "you" : labelFor(selectedModel)}
            </div>
            <div
              style={{
                background: msg.role === "user" ? "#252535" : "#1e1e26",
                border: "1px solid",
                borderColor: msg.role === "user" ? "#3a3a50" : "#2a2a30",
                borderRadius: 8,
                padding: "10px 14px",
                fontSize: 13,
                color: "#e2e2e8",
                lineHeight: 1.65,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {msg.content || <span style={{ color: "#505060" }}>▌</span>}
            </div>
          </div>
        ))}
        {error && (
          <div
            style={{
              background: "#2a1010",
              border: "1px solid #ef444430",
              borderRadius: 6,
              padding: "10px 14px",
              fontSize: 12,
              color: "#ef4444",
            }}
          >
            {error}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Input */}
      <div style={{ display: "flex", gap: 8 }}>
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Type a message..."
          rows={2}
          disabled={streaming}
          style={{
            flex: 1,
            padding: "10px 14px",
            background: "#17171a",
            border: "1px solid #2a2a30",
            borderRadius: 8,
            color: "#e2e2e8",
            fontSize: 13,
            resize: "none",
            outline: "none",
            lineHeight: 1.5,
            fontFamily: "inherit",
            opacity: streaming ? 0.6 : 1,
          }}
        />
        <button
          onClick={() => void send()}
          disabled={streaming || !input.trim()}
          style={{
            padding: "0 24px",
            background: streaming ? "#404055" : "#7c6dfa",
            border: "none",
            borderRadius: 8,
            color: "#fff",
            fontSize: 14,
            fontWeight: 500,
            cursor: streaming ? "default" : "pointer",
            minWidth: 80,
          }}
        >
          {streaming ? "···" : "Send"}
        </button>
      </div>
    </div>
  );
}

const secondaryBtnStyle: React.CSSProperties = {
  padding: "8px 16px",
  background: "transparent",
  border: "1px solid #2a2a30",
  borderRadius: 6,
  color: "#909090",
  fontSize: 13,
  cursor: "pointer",
};

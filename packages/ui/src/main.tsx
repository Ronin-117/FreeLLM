import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { api } from "./lib/api";
import { Dashboard } from "./pages/Dashboard";
import { Integration } from "./pages/Integration";
import { Login } from "./pages/Login";
import { Playground } from "./pages/Playground";
import { Projects } from "./pages/Projects";
import { Providers } from "./pages/Providers";
import { Usage } from "./pages/Usage";
import "./global.css";

function App() {
  const [appName, setAppName] = useState("FreeLLM");
  const [versionLabel, setVersionLabel] = useState("v1.0.0");
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [user, setUser] = useState<{ id: string; username: string } | null>(null);

  const checkSession = useCallback(async () => {
    try {
      const [cfg, sess] = await Promise.all([
        api.publicConfig().catch(() => null),
        api.auth.session(),
      ]);
      if (cfg?.appName) setAppName(cfg.appName);
      if (cfg?.displayVersion) {
        setVersionLabel(cfg.displayVersion);
      } else if (cfg?.version) {
        setVersionLabel(`v${cfg.version}`);
      }
      setNeedsSetup(sess.needsSetup);
      setUser(sess.authenticated ? sess.user : null);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  const handleUnauth = useCallback(() => {
    setUser(null);
    void checkSession();
  }, [checkSession]);

  async function handleLogout() {
    await api.auth.logout().catch(() => {});
    setUser(null);
    setNeedsSetup(false);
  }

  let content: JSX.Element;
  if (loading) {
    content = (
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "var(--text-muted)",
          fontSize: 13,
        }}
      >
        Initializing router...
      </div>
    );
  } else if (!user) {
    content = (
      <Login
        appName={appName}
        needsSetup={needsSetup}
        onAuthenticated={(u) => {
          setUser(u);
          setNeedsSetup(false);
        }}
      />
    );
  } else {
    content = (
      <BrowserRouter>
        <Routes>
          <Route element={<Layout appName={appName} username={user.username} onLogout={handleLogout} />}>
            <Route index element={<Dashboard onUnauth={handleUnauth} />} />
            <Route path="/projects" element={<Projects onUnauth={handleUnauth} />} />
            <Route path="/providers" element={<Providers onUnauth={handleUnauth} />} />
            <Route path="/usage" element={<Usage onUnauth={handleUnauth} />} />
            <Route path="/playground" element={<Playground onUnauth={handleUnauth} />} />
            <Route path="/integration" element={<Integration onUnauth={handleUnauth} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    );
  }

  return (
    <>
      {content}
      <div className="version-corner" aria-label="Application version">
        {versionLabel}
      </div>
    </>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Root element not found");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

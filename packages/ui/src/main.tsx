/**
 * packages/ui/src/main.tsx
 *
 * React app entry point.
 *
 * Auth gate: if no API key is stored, show the Login page.
 * Once logged in, show the full admin dashboard.
 * If any page gets a 401, they call onLogout() which returns to Login.
 */

import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { auth } from "./lib/auth";
import { Dashboard } from "./pages/Dashboard";
import { Login } from "./pages/Login";
import { Playground } from "./pages/Playground";
import { Providers } from "./pages/Providers";
import { Usage } from "./pages/Usage";
import "./global.css";

function App() {
  const [loggedIn, setLoggedIn] = useState(() => auth.isLoggedIn());

  function handleLogout() {
    auth.clearKey();
    setLoggedIn(false);
  }

  if (!loggedIn) {
    return <Login onLogin={() => setLoggedIn(true)} />;
  }

  return (
    <BrowserRouter basename="/admin">
      <Routes>
        <Route element={<Layout onLogout={handleLogout} />}>
          <Route index element={<Dashboard onUnauth={handleLogout} />} />
          <Route path="providers" element={<Providers onUnauth={handleLogout} />} />
          <Route path="usage" element={<Usage onUnauth={handleLogout} />} />
          <Route path="playground" element={<Playground />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Root element not found");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

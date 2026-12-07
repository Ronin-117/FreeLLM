import { NavLink, Outlet, useLocation } from "react-router-dom";

const NAV_ITEMS = [
  { to: "/", label: "Overview" },
  { to: "/projects", label: "Projects" },
  { to: "/providers", label: "Providers" },
  { to: "/usage", label: "Usage" },
  { to: "/playground", label: "Playground" },
  { to: "/integration", label: "Integration" },
];

const ROUTE_TITLES: Record<string, string> = {
  "/": "Overview",
  "/projects": "Projects & Routing Keys",
  "/providers": "Free-Tier Providers",
  "/usage": "Request Logs",
  "/playground": "Live Playground",
  "/integration": "API Integration & Agent Prompt",
};

interface LayoutProps {
  appName: string;
  username: string;
  onLogout: () => void;
}

export function Layout({ appName, username, onLogout }: LayoutProps) {
  const location = useLocation();
  const pageTitle = ROUTE_TITLES[location.pathname] ?? "Overview";

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">{appName}</div>

        <nav className="sidebar-nav" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === "/"}
              className={({ isActive }) =>
                `nav-link ${isActive ? "nav-link-active" : ""}`
              }
            >
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-footer">
          <span
            style={{
              fontSize: 12.5,
              color: "var(--text-secondary)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {username}
          </span>
          <button
            type="button"
            onClick={onLogout}
            className="btn btn-ghost"
            style={{ padding: "5px 10px", fontSize: 12 }}
          >
            Sign out
          </button>
        </div>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <span style={{ color: "var(--text-muted)" }}>{appName}</span>
            <span style={{ color: "var(--text-muted)" }}>/</span>
            <span style={{ color: "var(--text-primary)", fontWeight: 500 }}>{pageTitle}</span>
          </div>

          <NavLink to="/projects" className="btn btn-primary" style={{ padding: "6px 14px" }}>
            Manage Project Keys
          </NavLink>
        </header>

        <main className="main-content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

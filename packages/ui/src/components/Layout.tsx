/**
 * packages/ui/src/components/Layout.tsx
 *
 * Root layout — sidebar navigation + main content area.
 */

import { NavLink, Outlet } from "react-router-dom";
import styles from "./Layout.module.css";

const NAV_ITEMS = [
  { to: "/", label: "Dashboard", icon: "◈" },
  { to: "/providers", label: "Providers", icon: "⊞" },
  { to: "/usage", label: "Usage", icon: "◎" },
  { to: "/playground", label: "Playground", icon: "▷" },
];

interface LayoutProps {
  onLogout: () => void;
}

export function Layout({ onLogout }: LayoutProps) {
  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar}>
        <div className={styles.brand}>
          <span className={styles.brandIcon}>⊛</span>
          <span className={styles.brandName}>LLM Gateway</span>
        </div>

        <nav className={styles.nav}>
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === "/"}
              className={({ isActive }) =>
                `${styles.navItem} ${isActive ? styles.navItemActive : ""}`
              }
            >
              <span className={styles.navIcon}>{item.icon}</span>
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>

        <div className={styles.sidebarFooter}>
          <button
            onClick={onLogout}
            style={{
              background: "transparent",
              border: "none",
              color: "#606070",
              fontSize: 12,
              cursor: "pointer",
              padding: "4px 0",
              display: "block",
              width: "100%",
              textAlign: "left",
            }}
          >
            ⊘ Sign out
          </button>
          <span className={styles.version}>v0.1.0</span>
        </div>
      </aside>

      <main className={styles.main}>
        <Outlet />
      </main>
    </div>
  );
}

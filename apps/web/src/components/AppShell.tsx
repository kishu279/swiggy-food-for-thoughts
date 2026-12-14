import type { ReactNode } from "react";
import { NavLink } from "react-router";
import type { DemoRole } from "@campus-drop/shared";
import { Button } from "./Button.js";
import { ConnectionDot, type SocketConnectionState } from "./ConnectionDot.js";
import { BrandMark, Icon, type IconName } from "./Icon.js";

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  end?: boolean;
}

export function AppShell({
  role,
  roleLabel,
  navItems,
  connectionState,
  themeMode,
  showDemoBanner = false,
  onToggleTheme,
  onLogout,
  children,
}: {
  role: DemoRole | null;
  roleLabel: string;
  navItems: readonly NavItem[];
  connectionState: SocketConnectionState;
  themeMode: "light" | "dark";
  showDemoBanner?: boolean;
  onToggleTheme: () => void;
  onLogout?: () => void;
  children: ReactNode;
}) {
  const showBottomTabs = role === "student" || role === "rider";

  return (
    <div className="cd-shell">
      <a href="#main-content" className="cd-skip-link">
        Skip to main content
      </a>

      {showDemoBanner ? (
        <div className="cd-demo-banner" role="status">
          Demo with fictional data
        </div>
      ) : null}

      <header className="cd-topbar">
        <NavLink to="/" className="cd-brand">
          <BrandMark />
          <span>Campus Drop</span>
        </NavLink>

        <div className="cd-topbar-actions">
          {role ? <span className="cd-role-badge">{roleLabel}</span> : null}
          {role ? <ConnectionDot state={connectionState} /> : null}
          <Button
            variant="ghost"
            onClick={onToggleTheme}
            aria-label={
              themeMode === "dark"
                ? "Switch to light theme"
                : "Switch to dark theme"
            }
          >
            <Icon name={themeMode === "dark" ? "sun" : "moon"} size={17} />
          </Button>
          {role && onLogout ? (
            <Button variant="ghost" onClick={onLogout} aria-label="Log out">
              <Icon name="logout" size={17} />
              <span className="cd-logout-label">Log out</span>
            </Button>
          ) : null}
        </div>
      </header>

      <div className="cd-workspace">
        {navItems.length > 0 ? (
          <nav className="cd-sidebar" aria-label="Main navigation">
            {navItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={Boolean(item.end)}
                className={({ isActive }) =>
                  `cd-nav-link ${isActive ? "active" : ""}`.trim()
                }
              >
                <Icon name={item.icon} size={18} />
                <span>{item.label}</span>
              </NavLink>
            ))}
          </nav>
        ) : null}

        <main id="main-content" className="cd-main">
          {children}
        </main>
      </div>

      {showBottomTabs && navItems.length > 0 ? (
        <nav className="cd-bottom-nav" aria-label="Primary tabs">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={Boolean(item.end)}
              className={({ isActive }) =>
                `cd-nav-link ${isActive ? "active" : ""}`.trim()
              }
            >
              <Icon name={item.icon} size={18} />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>
      ) : null}
    </div>
  );
}

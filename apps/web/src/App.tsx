import { useEffect, useState, type ReactNode } from "react";
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useNavigate,
  useParams,
} from "react-router";
import type { DemoRole } from "@campus-drop/shared";
import { NotFoundPage } from "./app/NotFoundPage.js";
import {
  SessionProvider,
  homePathForRole,
  roleBadgeLabel,
  useSession,
} from "./app/session.js";
import { AppShell, type NavItem } from "./components/AppShell.js";
import { HubPage } from "./features/legacy/HubPage.js";
import { MetricsPage } from "./features/legacy/MetricsPage.js";
import { RiderPage } from "./features/legacy/RiderPage.js";
import { LoginPage } from "./features/student/LoginPage.js";
import { NewOrderPage } from "./features/student/NewOrderPage.js";
import { StudentHomePage } from "./features/student/StudentHomePage.js";
import { StudentOrdersPage } from "./features/student/StudentOrdersPage.js";
import { StudentTrackingPage } from "./features/student/StudentTrackingPage.js";
import { DEMO_BANNER_ENABLED } from "./lib/api.js";
import { RealtimeStatusContext, useCampusSocket } from "./lib/hooks.js";
import {
  applyThemeMode,
  getInitialThemeMode,
  type ThemeMode,
} from "./lib/theme.js";

function getNavItems(role: DemoRole | null): readonly NavItem[] {
  if (role === "student") {
    return [
      { to: "/student", label: "Home", icon: "home", end: true },
      { to: "/student/new", label: "New order", icon: "plus" },
      { to: "/student/orders", label: "Orders", icon: "orders" },
      { to: "/metrics", label: "Metrics", icon: "shield" },
    ];
  }
  if (role === "rider") {
    return [
      { to: "/rider", label: "Deliveries", icon: "bike", end: true },
      { to: "/metrics", label: "Metrics", icon: "shield" },
    ];
  }
  if (role === "hub") {
    return [
      { to: "/hub", label: "Hub desk", icon: "mapPin", end: true },
      { to: "/metrics", label: "Metrics", icon: "shield" },
    ];
  }
  return [];
}

function RequireRole({
  allowed,
  children,
}: {
  allowed: readonly DemoRole[];
  children: ReactNode;
}) {
  const { session } = useSession();
  if (!session) {
    return <Navigate to="/login" replace />;
  }
  if (!allowed.includes(session.role)) {
    return <Navigate to={homePathForRole(session.role)} replace />;
  }
  return <>{children}</>;
}

function LegacyOrderRedirect() {
  const { id } = useParams();
  return <Navigate to={`/student/orders/${id ?? ""}`} replace />;
}

function RootRedirect() {
  const { session } = useSession();
  if (!session) {
    return <Navigate to="/login" replace />;
  }
  return <Navigate to={homePathForRole(session.role)} replace />;
}

function AppLayout() {
  const { session, signOut } = useSession();
  const navigate = useNavigate();
  const [themeMode, setThemeMode] = useState<ThemeMode>(getInitialThemeMode);

  useEffect(() => {
    applyThemeMode(themeMode);
  }, [themeMode]);

  const connectionState = useCampusSocket([], {}, Boolean(session));

  async function handleLogout() {
    await signOut();
    navigate("/login", { replace: true });
  }

  return (
    <AppShell
      role={session?.role ?? null}
      roleLabel={roleBadgeLabel(session)}
      navItems={getNavItems(session?.role ?? null)}
      connectionState={connectionState}
      themeMode={themeMode}
      showDemoBanner={DEMO_BANNER_ENABLED}
      onToggleTheme={() =>
        setThemeMode((prev) => (prev === "dark" ? "light" : "dark"))
      }
      onLogout={() => void handleLogout()}
    >
      <RealtimeStatusContext.Provider value={connectionState}>
        <Routes>
          <Route path="/" element={<RootRedirect />} />
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/student"
            element={
              <RequireRole allowed={["student"]}>
                <StudentHomePage />
              </RequireRole>
            }
          />
          <Route
            path="/student/new"
            element={
              <RequireRole allowed={["student"]}>
                <NewOrderPage />
              </RequireRole>
            }
          />
          <Route
            path="/student/orders"
            element={
              <RequireRole allowed={["student"]}>
                <StudentOrdersPage />
              </RequireRole>
            }
          />
          <Route
            path="/student/orders/:id"
            element={
              <RequireRole allowed={["student"]}>
                <StudentTrackingPage />
              </RequireRole>
            }
          />
          <Route
            path="/orders"
            element={<Navigate to="/student/orders" replace />}
          />
          <Route path="/orders/:id" element={<LegacyOrderRedirect />} />
          <Route
            path="/rider"
            element={
              <RequireRole allowed={["rider"]}>
                <RiderPage />
              </RequireRole>
            }
          />
          <Route
            path="/hub"
            element={
              <RequireRole allowed={["hub"]}>
                <HubPage />
              </RequireRole>
            }
          />
          <Route
            path="/metrics"
            element={
              <RequireRole allowed={["student", "rider", "hub"]}>
                <MetricsPage />
              </RequireRole>
            }
          />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </RealtimeStatusContext.Provider>
    </AppShell>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <SessionProvider>
        <AppLayout />
      </SessionProvider>
    </BrowserRouter>
  );
}

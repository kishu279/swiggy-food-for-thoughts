import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { DemoRole } from "@campus-drop/shared";
import { demoLogin, demoLogout } from "../lib/api.js";

export interface DemoSessionInfo {
  role: DemoRole;
  actorId: string;
}

interface SessionContextValue {
  session: DemoSessionInfo | null;
  signIn: (
    role: DemoRole,
    options?: { studentId?: string; riderId?: string; staffCode?: string },
  ) => Promise<void>;
  signOut: () => Promise<void>;
  clearSession: () => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function homePathForRole(role: DemoRole): string {
  if (role === "student") return "/student";
  if (role === "rider") return "/rider";
  return "/hub";
}

export function roleBadgeLabel(session: DemoSessionInfo | null): string {
  if (!session) return "";
  if (session.role === "student") return `Student · ${session.actorId}`;
  if (session.role === "rider") return `Rider · ${session.actorId}`;
  return "Hub staff";
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<DemoSessionInfo | null>(null);

  const signIn = useCallback(
    async (
      role: DemoRole,
      options?: { studentId?: string; riderId?: string; staffCode?: string },
    ) => {
      await demoLogin(role, options);
      if (role === "student") {
        setSession({ role, actorId: options?.studentId ?? "stu-1" });
      } else if (role === "rider") {
        setSession({ role, actorId: options?.riderId ?? "rider-1" });
      } else {
        setSession({ role, actorId: "hub-staff" });
      }
    },
    [],
  );

  const signOut = useCallback(async () => {
    try {
      await demoLogout();
    } finally {
      setSession(null);
    }
  }, []);

  const clearSession = useCallback(() => {
    setSession(null);
  }, []);

  const value = useMemo(
    () => ({ session, signIn, signOut, clearSession }),
    [session, signIn, signOut, clearSession],
  );

  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error("useSession must be used within SessionProvider");
  }
  return ctx;
}

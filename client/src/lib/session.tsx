import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { SessionResponse, type UserSummary } from "@quiz/shared";
import { apiFetch, setCsrfToken } from "./apiFetch.ts";

async function readSession() {
  const session = SessionResponse.parse(await apiFetch("/api/auth/session"));
  setCsrfToken(session.csrfToken);
  return session.user;
}
let bootstrap: ReturnType<typeof readSession> | undefined;
const SessionContext = createContext<{
  user: UserSummary | null;
  login: (email: string, password: string) => Promise<UserSummary>;
  logout: () => Promise<void>;
} | null>(null);
export const useSession = () => useContext(SessionContext)!;
export const workspace = (user: UserSummary) =>
  user.role === "TEACHER" ? "/teacher" : "/student";

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserSummary | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === "quiz-studio:account-change") {
        setReady(false);
        setUser(null);
        setRefresh((n) => n + 1);
      }
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  function notifyTabs() {
    try {
      localStorage.setItem("quiz-studio:account-change", crypto.randomUUID());
    } catch {
      /* private browsing */
    }
  }
  useEffect(() => {
    let active = true;
    setError(false);
    bootstrap ??= readSession().finally(() => {
      bootstrap = undefined;
    });
    bootstrap
      .then((value) => {
        if (active) {
          setUser(value);
          setReady(true);
        }
      })
      .catch(() => {
        if (active) setError(true);
      });
    function expired() {
      setReady(false);
      setUser(null);
      setRefresh((n) => n + 1);
    }
    window.addEventListener("quiz-session-expired", expired);
    return () => {
      active = false;
      window.removeEventListener("quiz-session-expired", expired);
    };
  }, [refresh]);
  async function login(email: string, password: string) {
    const session = SessionResponse.parse(
      await apiFetch("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      }),
    );
    if (!session.user) throw new Error("Sign-in was not confirmed.");
    setCsrfToken(session.csrfToken);
    setUser(session.user);
    notifyTabs();
    return session.user;
  }
  async function logout() {
    await apiFetch("/api/auth/logout", { method: "POST", body: "{}" });
    try {
      for (const key of Object.keys(sessionStorage)) {
        if (
          key.startsWith("quiz-studio:" + user?.id + ":draft:") ||
          key.startsWith("quiz-studio:student-demo:draft:v1:")
        )
          sessionStorage.removeItem(key);
      }
    } catch {
      /* The session has already been revoked. */
    }
    setCsrfToken("");
    setUser(null);
    setReady(false);
    try {
      await readSession();
      setReady(true);
    } catch {
      setRefresh((n) => n + 1);
    } finally {
      notifyTabs();
    }
  }
  if (error)
    return (
      <main className="boot">
        <h1>Quiz Studio</h1>
        <p role="alert">Could not connect to the quiz server.</p>
        <button onClick={() => setRefresh((n) => n + 1)}>Try again</button>
      </main>
    );
  if (!ready)
    return (
      <main className="boot" role="status">
        Opening Quiz Studio…
      </main>
    );
  return (
    <SessionContext.Provider value={{ user, login, logout }}>
      {children}
    </SessionContext.Provider>
  );
}
export function RoleGate({ role }: { role: UserSummary["role"] }) {
  const { user } = useSession();
  const location = useLocation();
  if (!user)
    return (
      <Navigate to="/login" state={{ returnTo: location.pathname }} replace />
    );
  if (user.role !== role) return <Navigate to={workspace(user)} replace />;
  return <Outlet />;
}

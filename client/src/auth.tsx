import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { api, setToken } from "./api";

export type Household = {
  id: number;
  name: string;
  invite_code: string;
  members: { id: number; username: string; is_admin: boolean; disabled: boolean }[];
};

export type User = {
  id: number;
  username: string;
  is_admin: boolean;
  /** Joining with the invite code only works when the server allows registration. */
  open_registration?: boolean;
  household: Household;
};

type AuthState = {
  user: User | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  refreshUser: () => Promise<void>;
  logout: () => void;
  logoutEverywhere: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    const { user: u } = await api<{ user: User }>("/api/me");
    setUser(u);
  }, []);

  const refresh = useCallback(async () => {
    try {
      // With no access token in memory yet, /api/me returns 401 and the api
      // helper renews it from the httpOnly refresh cookie before retrying.
      await refreshUser();
    } catch {
      setToken(null);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [refreshUser]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Keep tabs in step: a sign-in or sign-out in one tab tells the others.
  const channel = useMemo(
    () =>
      typeof BroadcastChannel === "undefined"
        ? null
        : new BroadcastChannel("ebb-and-flow-auth"),
    []
  );
  useEffect(() => {
    if (!channel) return;
    function onMessage(e: MessageEvent) {
      if (e.data === "logout") {
        setToken(null);
        setUser(null);
        setLoading(false);
      } else if (e.data === "login") {
        void refresh();
      }
    }
    channel.addEventListener("message", onMessage);
    return () => channel.removeEventListener("message", onMessage);
  }, [channel, refresh]);

  const login = useCallback(
    async (username: string, password: string) => {
      const { token, user: u } = await api<{ token: string; user: User }>(
        "/api/auth/login",
        {
          method: "POST",
          body: JSON.stringify({ username, password }),
        }
      );
      setToken(token);
      setUser(u);
      channel?.postMessage("login");
    },
    [channel]
  );

  /** Sign out this device only. */
  const logout = useCallback(() => {
    void api("/api/auth/logout", { method: "POST", body: "{}" }).catch(() => {
      /* ignore network errors on logout */
    });
    setToken(null);
    setUser(null);
    channel?.postMessage("logout");
  }, [channel]);

  /** Sign out every device signed in to this account. */
  const logoutEverywhere = useCallback(async () => {
    await api("/api/auth/logout-all", { method: "POST", body: "{}" });
    setToken(null);
    setUser(null);
    channel?.postMessage("logout");
  }, [channel]);

  const value = useMemo(
    () => ({
      user,
      loading,
      login,
      refreshUser,
      logout,
      logoutEverywhere,
    }),
    [user, loading, login, refreshUser, logout, logoutEverywhere]
  );

  return (
    <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth outside AuthProvider");
  return ctx;
}

/**
 * Access token lives in memory only. The long-lived refresh token is an
 * httpOnly cookie set by the server, so page script (or anything injected into
 * it) can never read it. Each tab renews its own access token as needed.
 */
let accessToken: string | null = null;

/** Keys used before the cookie existed; read once to migrate, then removed. */
const LEGACY_TOKEN_KEY = "envelope_budget_token";
const LEGACY_REFRESH_KEY = "envelope_budget_refresh";

export function getToken(): string | null {
  return accessToken;
}

export function setToken(token: string | null): void {
  accessToken = token;
}

function takeLegacyRefreshToken(): string | null {
  try {
    const rt = localStorage.getItem(LEGACY_REFRESH_KEY);
    localStorage.removeItem(LEGACY_REFRESH_KEY);
    localStorage.removeItem(LEGACY_TOKEN_KEY);
    return rt;
  } catch {
    return null;
  }
}

let refreshInFlight: Promise<boolean> | null = null;

/** Exchange the refresh cookie for a new access token. */
export async function tryRefreshAccessToken(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    try {
      const legacy = takeLegacyRefreshToken();
      const res = await fetch("/api/auth/refresh", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(legacy ? { refreshToken: legacy } : {}),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { token?: string };
      if (typeof data.token !== "string") return false;
      setToken(data.token);
      return true;
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

export async function api<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const skipRefreshRetry = path.startsWith("/api/auth/");

  const run = async (): Promise<Response> => {
    const token = getToken();
    const headers: HeadersInit = {
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
    };
    if (token) {
      (headers as Record<string, string>)["Authorization"] = `Bearer ${token}`;
    }
    return fetch(path, { credentials: "same-origin", ...options, headers });
  };

  let res = await run();
  if (res.status === 401 && !skipRefreshRetry) {
    const refreshed = await tryRefreshAccessToken();
    if (refreshed) {
      res = await run();
    }
  }

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      // Non-JSON response (e.g. an HTML 502 page from a reverse proxy);
      // fall through and surface the HTTP status instead of a parse error.
    }
  }
  if (!res.ok) {
    const errField = (data as { error?: unknown } | null)?.error;
    const msg = typeof errField === "string" ? errField : res.statusText;
    throw new Error(msg || "Request failed");
  }
  return data as T;
}

/** Download a file from an authenticated GET endpoint (e.g. a CSV export). */
export async function downloadFile(path: string, fallbackName: string): Promise<void> {
  const run = () =>
    fetch(path, {
      credentials: "same-origin",
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
    });
  let res = await run();
  if (res.status === 401 && (await tryRefreshAccessToken())) res = await run();
  if (!res.ok) throw new Error(res.status === 401 ? "Please sign in again" : "Download failed");
  const blob = await res.blob();
  const cd = res.headers.get("content-disposition") ?? "";
  const name = /filename="([^"]+)"/.exec(cd)?.[1] ?? fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

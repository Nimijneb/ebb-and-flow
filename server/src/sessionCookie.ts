import type { Request, Response } from "express";
import { REFRESH_DAYS } from "./refreshTokens.js";

/** httpOnly cookie that carries the opaque refresh token; never readable by page script. */
export const REFRESH_COOKIE = "ebb_refresh";
const COOKIE_PATH = "/api/auth";

/** Read one cookie value from the Cookie header (no extra dependency needed). */
export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i === -1) continue;
    if (part.slice(0, i).trim() !== name) continue;
    const raw = part.slice(i + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Secure when the browser reached us over HTTPS, directly or through a
 * TLS-terminating proxy. On plain-HTTP LAN access the flag is left off, or the
 * browser would drop the cookie and nobody could stay signed in.
 */
function isHttps(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.get("x-forwarded-proto");
  return typeof proto === "string" && proto.split(",")[0].trim() === "https";
}

export function setRefreshCookie(req: Request, res: Response, plain: string): void {
  res.cookie(REFRESH_COOKIE, plain, {
    httpOnly: true,
    sameSite: "strict",
    secure: isHttps(req),
    path: COOKIE_PATH,
    maxAge: REFRESH_DAYS * 24 * 60 * 60 * 1000,
  });
}

export function clearRefreshCookie(req: Request, res: Response): void {
  res.clearCookie(REFRESH_COOKIE, {
    httpOnly: true,
    sameSite: "strict",
    secure: isHttps(req),
    path: COOKIE_PATH,
  });
}

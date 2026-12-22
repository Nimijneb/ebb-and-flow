/**
 * Failed-sign-in throttling per account, on top of the per-IP rate limit.
 *
 * Two budgets, both in memory (reset on restart):
 * - per account + client IP: 5 failures, then a wait that doubles from 1 minute
 *   up to 15 minutes. Stops a guesser on one connection quickly.
 * - per account overall: 30 failures per hour from all IPs, then 15 minutes.
 *   Slows a guesser spread over many IPs without letting one person lock an
 *   account for long.
 * A successful sign-in clears that account's counters for that IP.
 */

type Entry = { fails: number; lockedUntil: number; windowStart: number };

const PAIR_FREE_FAILS = 5;
const PAIR_BASE_LOCK_MS = 60_000;
const PAIR_MAX_LOCK_MS = 15 * 60_000;
const ACCOUNT_WINDOW_MS = 60 * 60_000;
const ACCOUNT_MAX_FAILS = 30;
const ACCOUNT_LOCK_MS = 15 * 60_000;
const MAX_ENTRIES = 10_000;

const pairs = new Map<string, Entry>();
const accounts = new Map<string, Entry>();

function key(username: string, ip: string): string {
  return `${username.toLowerCase()}\u0000${ip}`;
}

function trim(map: Map<string, Entry>): void {
  if (map.size <= MAX_ENTRIES) return;
  const now = Date.now();
  for (const [k, v] of map) {
    if (v.lockedUntil < now && now - v.windowStart > ACCOUNT_WINDOW_MS) map.delete(k);
  }
  // Still too big (e.g. a spray of random usernames): drop the oldest.
  while (map.size > MAX_ENTRIES) {
    const first = map.keys().next().value;
    if (first === undefined) break;
    map.delete(first);
  }
}

/** Seconds to wait before this sign-in may be tried, or 0 if allowed now. */
export function loginRetryAfterSeconds(username: string, ip: string): number {
  const now = Date.now();
  const p = pairs.get(key(username, ip));
  const a = accounts.get(username.toLowerCase());
  const until = Math.max(p?.lockedUntil ?? 0, a?.lockedUntil ?? 0);
  return until > now ? Math.ceil((until - now) / 1000) : 0;
}

export function recordLoginFailure(username: string, ip: string): void {
  const now = Date.now();
  const pk = key(username, ip);
  const p = pairs.get(pk) ?? { fails: 0, lockedUntil: 0, windowStart: now };
  p.fails += 1;
  if (p.fails >= PAIR_FREE_FAILS) {
    const steps = p.fails - PAIR_FREE_FAILS;
    const lock = Math.min(PAIR_BASE_LOCK_MS * 2 ** steps, PAIR_MAX_LOCK_MS);
    p.lockedUntil = now + lock;
  }
  pairs.set(pk, p);

  const ak = username.toLowerCase();
  let a = accounts.get(ak);
  if (!a || now - a.windowStart > ACCOUNT_WINDOW_MS) {
    a = { fails: 0, lockedUntil: a?.lockedUntil ?? 0, windowStart: now };
  }
  a.fails += 1;
  if (a.fails >= ACCOUNT_MAX_FAILS) {
    a.lockedUntil = now + ACCOUNT_LOCK_MS;
    a.fails = 0;
    a.windowStart = now;
  }
  accounts.set(ak, a);
  trim(pairs);
  trim(accounts);
}

export function recordLoginSuccess(username: string, ip: string): void {
  pairs.delete(key(username, ip));
}

/** Test hook. */
export function resetLoginThrottle(): void {
  pairs.clear();
  accounts.clear();
}

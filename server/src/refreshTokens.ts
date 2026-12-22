import crypto from "node:crypto";
import type Database from "better-sqlite3";

/** How long a device stays signed in without being used. */
export const REFRESH_DAYS = 30;
/** Most devices one account can be signed in on at once; the oldest is dropped. */
const MAX_DEVICES_PER_USER = 10;
/**
 * A refresh token that was just rotated may be presented again for a short
 * time (two tabs, or a retry after a dropped response) without counting as
 * theft. After this window, reuse revokes that device's session.
 */
const ROTATION_GRACE_SECONDS = 60;
/** How long exchanged tokens are remembered for replay detection. */
const ROTATED_TOKEN_MEMORY_HOURS = 48;

export function hashRefreshToken(plain: string): string {
  return crypto.createHash("sha256").update(plain, "utf8").digest("hex");
}

function newPlainToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

function insertRow(
  db: Database.Database,
  userId: number,
  familyId: string,
  userAgent: string | null
): string {
  const plain = newPlainToken();
  db.prepare(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, family_id, user_agent, last_used_at)
     VALUES (?, ?, datetime('now', ?), ?, ?, datetime('now'))`
  ).run(userId, hashRefreshToken(plain), `+${REFRESH_DAYS} days`, familyId, userAgent);
  return plain;
}

function pruneUser(db: Database.Database, userId: number): void {
  db.prepare(
    `DELETE FROM refresh_tokens
     WHERE user_id = ? AND julianday(expires_at) <= julianday('now')`
  ).run(userId);
  // Keep only the newest MAX_DEVICES_PER_USER device sessions.
  db.prepare(
    `DELETE FROM refresh_tokens
     WHERE user_id = ? AND family_id NOT IN (
       SELECT family_id FROM refresh_tokens
       WHERE user_id = ? AND rotated_at IS NULL
       ORDER BY id DESC LIMIT ?
     )`
  ).run(userId, userId, MAX_DEVICES_PER_USER);
}

/** New device sign-in. Other devices stay signed in. Returns the opaque token. */
export function createDeviceSession(
  db: Database.Database,
  userId: number,
  userAgent: string | null
): string {
  const familyId = crypto.randomBytes(16).toString("hex");
  const plain = db.transaction(() => {
    const p = insertRow(db, userId, familyId, userAgent?.slice(0, 200) ?? null);
    pruneUser(db, userId);
    return p;
  })();
  return plain;
}

export type RotateResult =
  | { kind: "rotated"; userId: number; newRefreshPlain: string }
  | { kind: "grace"; userId: number }
  | { kind: "invalid" };

/**
 * Validate an opaque refresh token and rotate it. A token rotated within the
 * grace window still yields an access token (without a new refresh token);
 * older reuse is treated as a stolen token and ends that device's session.
 */
export function rotateRefreshToken(
  db: Database.Database,
  plainRefreshToken: string
): RotateResult {
  const h = hashRefreshToken(plainRefreshToken);
  return db.transaction((): RotateResult => {
    const row = db
      .prepare(
        `SELECT id, user_id, family_id, user_agent,
                rotated_at IS NOT NULL AS rotated,
                (julianday('now') - julianday(rotated_at)) * 86400 AS rotated_ago_s
         FROM refresh_tokens
         WHERE token_hash = ? AND julianday(expires_at) > julianday('now')`
      )
      .get(h) as
      | {
          id: number;
          user_id: number;
          family_id: string;
          user_agent: string | null;
          rotated: number;
          rotated_ago_s: number | null;
        }
      | undefined;
    if (!row) return { kind: "invalid" };
    if (row.rotated === 1) {
      if ((row.rotated_ago_s ?? Infinity) <= ROTATION_GRACE_SECONDS) {
        return { kind: "grace", userId: row.user_id };
      }
      db.prepare("DELETE FROM refresh_tokens WHERE family_id = ?").run(row.family_id);
      return { kind: "invalid" };
    }
    // Keep recently rotated tokens so a replay of a copied one is noticed;
    // forget ones rotated more than ROTATED_TOKEN_MEMORY_HOURS ago.
    db.prepare(
      `DELETE FROM refresh_tokens
       WHERE family_id = ? AND rotated_at IS NOT NULL
         AND julianday(rotated_at) < julianday('now', ?)`
    ).run(row.family_id, `-${ROTATED_TOKEN_MEMORY_HOURS} hours`);
    db.prepare("UPDATE refresh_tokens SET rotated_at = datetime('now') WHERE id = ?").run(
      row.id
    );
    const newPlain = insertRow(db, row.user_id, row.family_id, row.user_agent);
    return { kind: "rotated", userId: row.user_id, newRefreshPlain: newPlain };
  })();
}

/** Sign out one device: revoke the whole session the token belongs to. */
export function revokeDeviceSession(
  db: Database.Database,
  plainRefreshToken: string
): void {
  const h = hashRefreshToken(plainRefreshToken);
  const row = db
    .prepare("SELECT family_id FROM refresh_tokens WHERE token_hash = ?")
    .get(h) as { family_id: string } | undefined;
  if (!row) return;
  db.prepare("DELETE FROM refresh_tokens WHERE family_id = ?").run(row.family_id);
}

export function revokeAllRefreshTokensForUser(
  db: Database.Database,
  userId: number
): void {
  db.prepare("DELETE FROM refresh_tokens WHERE user_id = ?").run(userId);
}

/** Number of devices currently signed in for this account. */
export function countDeviceSessions(db: Database.Database, userId: number): number {
  const r = db
    .prepare(
      `SELECT COUNT(DISTINCT family_id) AS n FROM refresh_tokens
       WHERE user_id = ? AND rotated_at IS NULL AND julianday(expires_at) > julianday('now')`
    )
    .get(userId) as { n: number };
  return r.n;
}

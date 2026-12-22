import bcrypt from "bcryptjs";
import type Database from "better-sqlite3";
import { newInviteCode } from "./invite.js";

function adminUsernameFromEnv(): string | undefined {
  const raw =
    process.env.ADMIN_USERNAME?.trim() ??
    process.env.ADMIN_EMAIL?.trim();
  return raw ? raw.toLowerCase() : undefined;
}

/**
 * If ADMIN_USERNAME (or legacy ADMIN_EMAIL) and ADMIN_PASSWORD are set:
 * - Creates the admin user + household when missing
 * - If that username already exists, leaves it alone, except restoring admin
 *   when its household has no administrator (password never changed)
 */
export function seedAdminFromEnv(db: Database.Database): void {
  const username = adminUsernameFromEnv();
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) {
    return;
  }
  if (password.length < 8) {
    console.warn(
      "ADMIN_PASSWORD must be at least 8 characters; skipping admin seed."
    );
    return;
  }

  const row = db
    .prepare("SELECT id, household_id FROM users WHERE username = ?")
    .get(username) as { id: number; household_id: number | null } | undefined;

  if (row) {
    // The account already exists. Don't touch its password, and don't undo a
    // deliberate demotion on every restart: only restore admin when its
    // household has no administrator at all (a recovery path).
    const admins =
      row.household_id == null
        ? 0
        : (
            db
              .prepare(
                "SELECT COUNT(*) AS n FROM users WHERE household_id = ? AND is_admin = 1 AND disabled_at IS NULL"
              )
              .get(row.household_id) as { n: number }
          ).n;
    if (admins === 0) {
      db.prepare("UPDATE users SET is_admin = 1, disabled_at = NULL WHERE id = ?").run(row.id);
      console.log(`Household had no administrator; restored admin for: ${username}`);
    }
    if (row.household_id == null) {
      const code = newInviteCode();
      const info = db
        .prepare("INSERT INTO households (name, invite_code) VALUES (?, ?)")
        .run("Home", code);
      const hid = Number(info.lastInsertRowid);
      db.prepare("UPDATE users SET household_id = ? WHERE id = ?").run(
        hid,
        row.id
      );
    }
    console.log(
      "ADMIN_USERNAME already exists; ADMIN_PASSWORD is not used and can be removed from your environment."
    );
    return;
  }

  const code = newInviteCode();
  const hInfo = db
    .prepare("INSERT INTO households (name, invite_code) VALUES (?, ?)")
    .run("Home", code);
  const householdId = Number(hInfo.lastInsertRowid);
  const hash = bcrypt.hashSync(password, 12);
  db.prepare(
    `INSERT INTO users (username, password_hash, household_id, is_admin)
     VALUES (?, ?, ?, 1)`
  ).run(username, hash, householdId);
  console.log(`Seeded admin user: ${username}`);
}

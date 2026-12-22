import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { newInviteCode } from "./invite.js";

const dbPath = process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "envelopes.db");
process.umask(0o077);

export function getDbPath(): string {
  return dbPath;
}

export function openDb(): Database.Database {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.chmodSync(dir, 0o700);
  }
  const db = new Database(dbPath);
  try {
    fs.chmodSync(dbPath, 0o600);
  } catch {
    // Best-effort hardening for hosts with restrictive FS/ACL behavior.
  }
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

function migrate(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS households (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL DEFAULT 'Home',
      invite_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS envelopes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      opening_balance_cents INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      envelope_id INTEGER NOT NULL REFERENCES envelopes(id) ON DELETE CASCADE,
      amount_cents INTEGER NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_envelopes_user ON envelopes(user_id);
    CREATE INDEX IF NOT EXISTS idx_transactions_envelope ON transactions(envelope_id);
    CREATE INDEX IF NOT EXISTS idx_transactions_user ON transactions(user_id);
  `);

  migrateHouseholds(db);
  migrateEnvelopeShared(db);
  migrateEnvelopeOwner(db);
  migrateScheduledTransactions(db);
  migrateScheduledTransactionLimits(db);
  migrateRefreshTokens(db);
  migrateDashboardEnvelopeOrder(db);
  migrateEnvelopeAssignedUser(db);
  migrateUserTokenVersion(db);
  migrateTimestampsToIsoUtc(db);
  migrateUserDisabled(db);
  migrateTransfers(db);
}

/** Moves between envelopes are two linked transactions sharing a transfer_id. */
function migrateTransfers(db: Database.Database): void {
  const cols = tableInfo(db, "transactions");
  if (!cols.some((c) => c.name === "transfer_id")) {
    db.exec("ALTER TABLE transactions ADD COLUMN transfer_id TEXT");
  }
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_transactions_transfer ON transactions(transfer_id)"
  );
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_transactions_envelope_created ON transactions(envelope_id, created_at, id)"
  );
}

/** Admins can turn a member's access off without deleting their history. */
function migrateUserDisabled(db: Database.Database): void {
  const userCols = tableInfo(db, "users");
  if (!userCols.some((c) => c.name === "disabled_at")) {
    db.exec("ALTER TABLE users ADD COLUMN disabled_at TEXT");
  }
}

/**
 * Older rows were stored by SQLite's datetime('now') as "YYYY-MM-DD HH:MM:SS"
 * (UTC, but with no zone marker), which browsers read as local time: evening
 * entries showed the next day, and they sorted wrongly next to ISO dates.
 * Rewrite them once as ISO 8601 UTC ("…T…Z"). Safe to run repeatedly.
 */
function migrateTimestampsToIsoUtc(db: Database.Database): void {
  for (const table of ["transactions", "envelopes"] as const) {
    db.prepare(
      `UPDATE ${table}
       SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at)
       WHERE created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]*'`
    ).run();
  }
}

/** Shared = visible to whole household; private = only creator (same household). */
function migrateEnvelopeShared(db: Database.Database): void {
  const envCols = tableInfo(db, "envelopes");
  if (!envCols.some((c) => c.name === "is_shared")) {
    db.exec(
      "ALTER TABLE envelopes ADD COLUMN is_shared INTEGER NOT NULL DEFAULT 1"
    );
  }
}

/** Who may edit private envelopes (admins); defaults to creator. */
function migrateEnvelopeOwner(db: Database.Database): void {
  const envCols = tableInfo(db, "envelopes");
  if (!envCols.some((c) => c.name === "owner_user_id")) {
    db.exec(
      "ALTER TABLE envelopes ADD COLUMN owner_user_id INTEGER REFERENCES users(id)"
    );
    db.prepare(
      "UPDATE envelopes SET owner_user_id = user_id WHERE owner_user_id IS NULL"
    ).run();
  }
}

/** Monthly Ebb/Flow automation; transactions are created as the owning user. */
function migrateScheduledTransactions(db: Database.Database): void {
  const t = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='scheduled_transactions'"
    )
    .get() as { name: string } | undefined;
  if (!t) {
    db.exec(`
      CREATE TABLE scheduled_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        envelope_id INTEGER NOT NULL REFERENCES envelopes(id) ON DELETE CASCADE,
        day_of_month INTEGER NOT NULL CHECK(day_of_month >= 1 AND day_of_month <= 31),
        type TEXT NOT NULL CHECK(type IN ('ebb','flow')),
        amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
        note TEXT NOT NULL DEFAULT 'Scheduled',
        enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
        last_run_month TEXT
      );
      CREATE INDEX idx_sched_user ON scheduled_transactions(user_id);
      CREATE INDEX idx_sched_envelope ON scheduled_transactions(envelope_id);
    `);
  }
}

/** End date / max-occurrence limits for scheduled transactions. */
function migrateScheduledTransactionLimits(db: Database.Database): void {
  const cols = tableInfo(db, "scheduled_transactions");
  const names = new Set(cols.map((c) => c.name));
  if (!names.has("end_date")) {
    db.exec(
      "ALTER TABLE scheduled_transactions ADD COLUMN end_date TEXT"
    );
  }
  if (!names.has("max_occurrences")) {
    db.exec(
      "ALTER TABLE scheduled_transactions ADD COLUMN max_occurrences INTEGER"
    );
  }
  if (!names.has("occurrence_count")) {
    db.exec(
      "ALTER TABLE scheduled_transactions ADD COLUMN occurrence_count INTEGER NOT NULL DEFAULT 0"
    );
  }
  if (!names.has("active_from")) {
    // First local date a schedule may run on. Existing schedules that have run
    // before may catch up from the month after their last run; ones that never
    // ran start today, so upgrading never back-dates a surprise transaction.
    db.exec("ALTER TABLE scheduled_transactions ADD COLUMN active_from TEXT");
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    db.prepare(
      `UPDATE scheduled_transactions SET active_from = CASE
         WHEN last_run_month IS NULL THEN ?
         ELSE date(last_run_month || '-01', '+1 month')
       END`
    ).run(today);
  }
}

function migrateRefreshTokens(db: Database.Database): void {
  const t = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='refresh_tokens'"
    )
    .get() as { name: string } | undefined;
  if (!t) {
    db.exec(`
      CREATE TABLE refresh_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_refresh_user ON refresh_tokens(user_id);
    `);
  }
  migrateRefreshTokenDevices(db);
}

/**
 * Per-device sessions: `family_id` groups a device's rotated tokens, `rotated_at`
 * marks a token that was exchanged (kept briefly to tell retries from theft).
 */
function migrateRefreshTokenDevices(db: Database.Database): void {
  const cols = new Set(tableInfo(db, "refresh_tokens").map((c) => c.name));
  if (!cols.has("family_id")) {
    db.exec("ALTER TABLE refresh_tokens ADD COLUMN family_id TEXT");
    db.exec(
      "UPDATE refresh_tokens SET family_id = lower(hex(randomblob(16))) WHERE family_id IS NULL"
    );
  }
  if (!cols.has("rotated_at")) {
    db.exec("ALTER TABLE refresh_tokens ADD COLUMN rotated_at TEXT");
  }
  if (!cols.has("user_agent")) {
    db.exec("ALTER TABLE refresh_tokens ADD COLUMN user_agent TEXT");
  }
  if (!cols.has("last_used_at")) {
    db.exec("ALTER TABLE refresh_tokens ADD COLUMN last_used_at TEXT");
  }
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_refresh_family ON refresh_tokens(family_id)"
  );
}

const TABLE_INFO_ALLOWLIST = new Set([
  "users",
  "households",
  "envelopes",
  "transactions",
  "scheduled_transactions",
  "refresh_tokens",
]);

function tableInfo(db: Database.Database, name: string): { name: string }[] {
  if (!TABLE_INFO_ALLOWLIST.has(name)) {
    throw new Error(`tableInfo: disallowed table name "${name}"`);
  }
  return db.pragma(`table_info(${name})`) as { name: string }[];
}

function migrateHouseholds(db: Database.Database): void {
  const userCols = tableInfo(db, "users");
  if (!userCols.some((c) => c.name === "household_id")) {
    db.exec(
      "ALTER TABLE users ADD COLUMN household_id INTEGER REFERENCES households(id)"
    );
  }

  const orphans = db
    .prepare("SELECT id FROM users WHERE household_id IS NULL")
    .all() as { id: number }[];
  for (const { id } of orphans) {
    const code = newInviteCode();
    const info = db
      .prepare("INSERT INTO households (name, invite_code) VALUES (?, ?)")
      .run("Home", code);
    const hid = Number(info.lastInsertRowid);
    db.prepare("UPDATE users SET household_id = ? WHERE id = ?").run(hid, id);
  }

  const envCols = tableInfo(db, "envelopes");
  if (!envCols.some((c) => c.name === "household_id")) {
    db.exec(
      "ALTER TABLE envelopes ADD COLUMN household_id INTEGER REFERENCES households(id)"
    );
  }

  db.prepare(
    `UPDATE envelopes SET household_id = (
      SELECT u.household_id FROM users u WHERE u.id = envelopes.user_id
    )
    WHERE household_id IS NULL`
  ).run();

  const stillNull = db
    .prepare("SELECT id FROM envelopes WHERE household_id IS NULL")
    .all() as { id: number }[];
  for (const { id } of stillNull) {
    const row = db
      .prepare("SELECT id FROM households ORDER BY id LIMIT 1")
      .get() as { id: number } | undefined;
    if (row) {
      db.prepare("UPDATE envelopes SET household_id = ? WHERE id = ?").run(
        row.id,
        id
      );
    }
  }

  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_envelopes_household ON envelopes(household_id)"
  );

  const userCols2 = tableInfo(db, "users");
  if (!userCols2.some((c) => c.name === "is_admin")) {
    db.exec("ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0");
  }

  migrateEmailToUsername(db);
}

/** Legacy DBs used `email`; rename once to `username`. */
function migrateEmailToUsername(db: Database.Database): void {
  const cols = tableInfo(db, "users");
  const hasEmail = cols.some((c) => c.name === "email");
  const hasUsername = cols.some((c) => c.name === "username");
  if (hasEmail && !hasUsername) {
    db.exec("ALTER TABLE users RENAME COLUMN email TO username");
  }
}

/** JSON array of envelope ids — dashboard list order for this user. */
function migrateDashboardEnvelopeOrder(db: Database.Database): void {
  const userCols = tableInfo(db, "users");
  if (!userCols.some((c) => c.name === "dashboard_envelope_order_json")) {
    db.exec(
      "ALTER TABLE users ADD COLUMN dashboard_envelope_order_json TEXT"
    );
  }
}

/** Shared envelopes: who may edit (non-admins). Defaults to creator. */
function migrateEnvelopeAssignedUser(db: Database.Database): void {
  const envCols = tableInfo(db, "envelopes");
  if (!envCols.some((c) => c.name === "assigned_user_id")) {
    db.exec(
      "ALTER TABLE envelopes ADD COLUMN assigned_user_id INTEGER REFERENCES users(id)"
    );
    db.prepare(
      "UPDATE envelopes SET assigned_user_id = user_id WHERE is_shared = 1 AND assigned_user_id IS NULL"
    ).run();
  }
}

/** Monotonic session version; bump to invalidate all existing access tokens. */
function migrateUserTokenVersion(db: Database.Database): void {
  const userCols = tableInfo(db, "users");
  if (!userCols.some((c) => c.name === "token_version")) {
    db.exec(
      "ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0"
    );
  }
}

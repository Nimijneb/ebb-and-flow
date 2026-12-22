import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { localDateString } from "./schedule.js";

/**
 * Optional nightly database backups. Set BACKUP_DIR (e.g. /data/backups) and,
 * optionally, BACKUP_KEEP (default 14). Once a day, after 3 AM in the server's
 * time zone, SQLite's online backup writes a consistent copy (safe while the
 * app runs, unlike copying the .db file, which can miss recent changes held
 * in the -wal file). Copy this folder somewhere else for off-machine safety.
 */
const BACKUP_HOUR = 3;
const PREFIX = "envelopes-";

let running = false;

export function backupConfig(): { dir: string; keep: number } | null {
  const dir = process.env.BACKUP_DIR?.trim();
  if (!dir) return null;
  const keepRaw = Number(process.env.BACKUP_KEEP);
  const keep = Number.isInteger(keepRaw) && keepRaw > 0 ? keepRaw : 14;
  return { dir, keep };
}

export async function runDailyBackup(
  db: Database.Database,
  now: Date = new Date()
): Promise<string | null> {
  const cfg = backupConfig();
  if (!cfg || running || now.getHours() < BACKUP_HOUR) return null;
  const file = path.join(cfg.dir, `${PREFIX}${localDateString(now)}.db`);
  if (fs.existsSync(file)) return null;
  running = true;
  try {
    fs.mkdirSync(cfg.dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.partial`;
    await db.backup(tmp);
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
    const old = fs
      .readdirSync(cfg.dir)
      .filter((f) => f.startsWith(PREFIX) && f.endsWith(".db"))
      .sort()
      .reverse()
      .slice(cfg.keep);
    for (const f of old) fs.rmSync(path.join(cfg.dir, f), { force: true });
    console.log(`Backup written: ${file}`);
    return file;
  } finally {
    running = false;
  }
}

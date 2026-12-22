import type Database from "better-sqlite3";

/**
 * Monthly scheduled Ebb/Flow.
 *
 * Dates use the server's local time zone (set TZ, e.g. TZ=America/Denver).
 * Each schedule runs once per month on its day (29–31 fall back to the last
 * day of shorter months). If the server was off on that day, the missed run is
 * recorded when it comes back, dated on the day it was due, for up to
 * MAX_CATCH_UP_MONTHS months back. Nothing runs for days before `active_from`
 * (creation, re-enabling, or moving the schedule), so edits never back-date.
 */
export const MAX_CATCH_UP_MONTHS = 3;

export type ScheduleTiming = {
  day_of_month: number;
  last_run_month: string | null;
  active_from: string | null;
  end_date: string | null;
  max_occurrences: number | null;
  occurrence_count: number;
};

/**
 * SQL condition (aliases s, e, u) that matches the app's edit rule
 * (`canEditEnvelope`): shared envelopes by an admin or the assigned member,
 * private envelopes by their owner. Same household only; turned-off members' schedules pause.
 */
export const SCHEDULE_CAN_RUN_SQL = `(
  e.household_id = u.household_id
  AND u.disabled_at IS NULL
  AND (
    (e.is_shared = 1 AND (u.is_admin = 1 OR COALESCE(e.assigned_user_id, e.user_id) = s.user_id))
    OR (e.is_shared = 0 AND COALESCE(e.owner_user_id, e.user_id) = s.user_id)
  )
)`;

const pad = (n: number) => String(n).padStart(2, "0");

/** YYYY-MM-DD in the server's local time zone. */
export function localDateString(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function monthKey(year: number, month0: number): string {
  return `${year}-${pad(month0 + 1)}`;
}

function dueDateIn(year: number, month0: number, dayOfMonth: number): string {
  const last = new Date(year, month0 + 1, 0).getDate();
  return `${year}-${pad(month0 + 1)}-${pad(Math.min(dayOfMonth, last))}`;
}

function parseMonthKey(k: string): { y: number; m0: number } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(k);
  if (!m) return null;
  return { y: Number(m[1]), m0: Number(m[2]) - 1 };
}

function addMonths(y: number, m0: number, n: number): { y: number; m0: number } {
  const t = y * 12 + m0 + n;
  return { y: Math.floor(t / 12), m0: ((t % 12) + 12) % 12 };
}

/**
 * Walk the months a schedule may run in, from the first month it hasn't run
 * (bounded by the catch-up window) forward, yielding due dates that pass the
 * active_from / end_date / max_occurrences limits.
 */
function* candidateDueDates(
  s: ScheduleTiming,
  today: Date,
  monthsAhead: number
): Generator<string> {
  const ty = today.getFullYear();
  const tm0 = today.getMonth();
  const windowStart = addMonths(ty, tm0, -(MAX_CATCH_UP_MONTHS - 1));
  let start = windowStart;
  const last = s.last_run_month ? parseMonthKey(s.last_run_month) : null;
  if (last) {
    const after = addMonths(last.y, last.m0, 1);
    if (after.y * 12 + after.m0 > start.y * 12 + start.m0) start = after;
  }
  let count = s.occurrence_count;
  const endIdx = ty * 12 + tm0 + monthsAhead;
  for (let idx = start.y * 12 + start.m0; idx <= endIdx; idx++) {
    const y = Math.floor(idx / 12);
    const m0 = idx % 12;
    const due = dueDateIn(y, m0, s.day_of_month);
    if (s.active_from && due < s.active_from) continue;
    if (s.end_date && due > s.end_date) return;
    if (s.max_occurrences !== null && count >= s.max_occurrences) return;
    count += 1;
    yield due;
  }
}

/** Due dates (YYYY-MM-DD, oldest first) that should have run by today and haven't. */
export function pendingRunDates(s: ScheduleTiming, today: Date): string[] {
  const todayStr = localDateString(today);
  const out: string[] = [];
  for (const due of candidateDueDates(s, today, 0)) {
    if (due > todayStr) break;
    out.push(due);
  }
  return out;
}

/** The next date this schedule will add a transaction, or null if it has ended. */
export function nextRunDate(s: ScheduleTiming, today: Date): string | null {
  const todayStr = localDateString(today);
  for (const due of candidateDueDates(s, today, 13)) {
    if (due >= todayStr) return due;
  }
  return null;
}

/** Local noon on a YYYY-MM-DD date, as ISO UTC: stays on that day in nearby zones. */
function noonIso(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0).toISOString();
}

type ScheduleRow = ScheduleTiming & {
  id: number;
  user_id: number;
  envelope_id: number;
  type: "ebb" | "flow";
  amount_cents: number;
  note: string;
};

let scheduleRunnerBusy = false;

export function runDueSchedules(db: Database.Database, now: Date = new Date()): void {
  if (scheduleRunnerBusy) return;
  scheduleRunnerBusy = true;
  try {
    const todayStr = localDateString(now);
    const rows = db
      .prepare(
        `SELECT s.id, s.user_id, s.envelope_id, s.day_of_month, s.type, s.amount_cents, s.note,
                s.last_run_month, s.active_from, s.end_date, s.max_occurrences, s.occurrence_count
         FROM scheduled_transactions s
         JOIN envelopes e ON e.id = s.envelope_id
         JOIN users u ON u.id = s.user_id
         WHERE s.enabled = 1 AND ${SCHEDULE_CAN_RUN_SQL}`
      )
      .all() as ScheduleRow[];

    // Schedules that can't run right now (envelope reassigned, member turned
    // off) restart from today, so if they become runnable again they don't
    // back-date the months they were skipped.
    db.prepare(
      `UPDATE scheduled_transactions SET active_from = ?
       WHERE enabled = 1 AND (active_from IS NULL OR active_from < ?)
         AND id IN (
           SELECT s.id FROM scheduled_transactions s
           JOIN envelopes e ON e.id = s.envelope_id
           JOIN users u ON u.id = s.user_id
           WHERE NOT ${SCHEDULE_CAN_RUN_SQL}
         )`
    ).run(todayStr, todayStr);

    const markRun = db.prepare(
      `UPDATE scheduled_transactions
       SET last_run_month = ?, occurrence_count = occurrence_count + 1
       WHERE id = ? AND (last_run_month IS NULL OR last_run_month < ?)`
    );
    const insertTx = db.prepare(
      `INSERT INTO transactions (user_id, envelope_id, amount_cents, note, created_at)
       VALUES (?, ?, ?, ?, ?)`
    );

    for (const row of rows) {
      const signed = row.type === "flow" ? row.amount_cents : -row.amount_cents;
      for (const due of pendingRunDates(row, now)) {
        const month = due.slice(0, 7);
        const createdAt = due === todayStr ? now.toISOString() : noonIso(due);
        db.transaction(() => {
          const updated = markRun.run(month, row.id, month);
          if (updated.changes !== 1) return;
          insertTx.run(row.user_id, row.envelope_id, signed, row.note, createdAt);
        })();
      }
    }
  } finally {
    scheduleRunnerBusy = false;
  }
}

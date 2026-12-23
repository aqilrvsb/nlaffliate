import db from "@/lib/db";
import { addDays, nowMYT, ymd } from "@/lib/tiktokAds";

/**
 * Spend re-checks for days whose stored data changed after their daily check (admin "Semakan Data").
 *
 * tiktok_recon_redo (brand_user_id, stat_date) is filled when a gap re-pull finishes (its range), when a creative
 * backlog pair-day is read, and once at deploy (every day with a red row). The history dispatcher starts one run
 * of its own per slot (app/api/cron/tiktok-sync ?redo=1): the brand with the oldest open day, up to REDO_MAX_DAYS
 * consecutive open days, lib/spendRecon.ts runSpendRecon with markRun false. done_at is stamped only when that
 * check read everything; a day re-queued during the run stays open. A failed window waits REDO_RETRY_MIN, and
 * one that ran out of time is retried REDO_SLOW_DAYS at a time.
 * Never at database level amber or worse; from 07:00 MYT never within ±5 min of :00 / :30 (WhatsApp slots).
 * Rows are never deleted: a re-queue re-opens the day, and the re-check overwrites the day's old rows.
 * Days newer than today − 9 are left to the daily check (yesterday and the 7 days before it).
 */
export const REDO_MAX_DAYS = 14;
/** After a window that ran out of time ("masa tamat…"): this many days. */
const REDO_SLOW_DAYS = 5;
const REDO_RETRY_MIN = 30;

/** The newest day a re-check takes (the daily check covers the 8 days after it). */
export const redoLatest = () => addDays(ymd(nowMYT()), -9);

/** Queue [from, to] (clamped to redoLatest) for a re-check. Never throws. */
export async function queueRedo(bid: number, from: string, to: string): Promise<void> {
  const last = redoLatest();
  const end = to < last ? to : last;
  if (!from || from > end) return;
  await db
    .prepare(
      `INSERT INTO tiktok_recon_redo (brand_user_id, stat_date)
       SELECT ?, g::date FROM generate_series(?::date, ?::date, interval '1 day') AS g
       ON CONFLICT (brand_user_id, stat_date) DO UPDATE SET added_at = now(), done_at = NULL, last_error = NULL`
    )
    .run(bid, from, end)
    .catch(() => null);
}

/** May a re-check start now? From 07:00 MYT never within ±5 min of :00 / :30. */
export function redoSlotOpen(): boolean {
  const t = new Date(Date.now() + 8 * 3_600_000);
  const hour = t.getUTCHours(), min = t.getUTCMinutes();
  const nearSlot = min >= 55 || min <= 5 || (min >= 25 && min <= 35);
  return hour < 7 || !nearSlot;
}

/** The next window: the brand with the oldest open day (usable connection, not tried in the last 30 min). */
export async function nextRedoWindow(): Promise<{ bid: number; from: string; to: string } | null> {
  const r = await db
    .prepare(
      `WITH b AS (
         SELECT x.brand_user_id, MIN(x.stat_date) AS first,
                -- its last window ran out of time: a shorter one
                bool_or(x.last_error ILIKE 'masa tamat%') AS slow
           FROM tiktok_recon_redo x
           JOIN tiktok_ads_connections c ON c.brand_user_id = x.brand_user_id AND NOT c.demo AND c.access_token_enc IS NOT NULL
          WHERE x.done_at IS NULL AND (x.tried_at IS NULL OR x.tried_at < now() - make_interval(mins => ?))
          GROUP BY 1 ORDER BY 2, 1 LIMIT 1)
       SELECT b.brand_user_id AS bid,
              (SELECT string_agg(to_char(y.stat_date, 'YYYY-MM-DD'), ',' ORDER BY y.stat_date) FROM tiktok_recon_redo y
                WHERE y.brand_user_id = b.brand_user_id AND y.done_at IS NULL
                  AND y.stat_date BETWEEN b.first AND b.first + (CASE WHEN b.slow THEN (?)::int ELSE (?)::int END)) AS days
         FROM b`
    )
    .get<{ bid: number; days: string | null }>(REDO_RETRY_MIN, REDO_SLOW_DAYS - 1, REDO_MAX_DAYS - 1);
  if (!r?.days) return null;
  const list = r.days.split(",");
  // Consecutive open days only (one check covers a continuous range).
  let to = list[0];
  for (const d of list.slice(1)) {
    if (d !== addDays(to, 1)) break;
    to = d;
  }
  return { bid: Number(r.bid), from: list[0], to };
}

/** After a window: done when the check read everything (and the day was not re-queued since startedAt). */
export async function markRedo(bid: number, from: string, to: string, startedAt: number, error?: string): Promise<void> {
  const since = new Date(startedAt).toISOString();
  if (!error)
    await db
      .prepare(
        `UPDATE tiktok_recon_redo SET done_at = now(), tried_at = now(), last_error = NULL
          WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date AND done_at IS NULL AND added_at <= ?::timestamptz`
      )
      .run(bid, from, to, since);
  await db
    .prepare(
      `UPDATE tiktok_recon_redo SET tried_at = now(), last_error = ?
        WHERE brand_user_id = ? AND stat_date BETWEEN ?::date AND ?::date AND done_at IS NULL`
    )
    .run(error ? error.slice(0, 200) : null, bid, from, to);
}

/**
 * One re-check at a time over every instance: a lease in settings (key recon_redo_running, value "<ms>:<rand>").
 * 90 s: longer than a run's 60 s cap, far shorter than the 10 min between history slots, so a run that was killed
 * never blocks the next slot. The ON CONFLICT row lock makes two claims at once take turns: the second one sees
 * the first one's fresh value and gets nothing back.
 */
const LEASE_KEY = "recon_redo_running";
const LEASE_MS = 90_000;

/** Take the lease: its token, or null while another re-check holds it. */
export async function claimRedoLease(): Promise<string | null> {
  const token = `${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
  const r = await db
    .prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
        WHERE CASE WHEN settings.value ~ '^[0-9]{1,15}:' THEN split_part(settings.value, ':', 1)::bigint < (?)::bigint ELSE true END
       RETURNING value`
    )
    .get<{ value: string }>(LEASE_KEY, token, Date.now() - LEASE_MS);
  return r?.value === token ? token : null;
}

/** Give the lease back (only while it is still ours). Never throws. */
export async function releaseRedoLease(token: string): Promise<void> {
  await db
    .prepare(`UPDATE settings SET value = '0:free' WHERE key = ? AND value = ?`)
    .run(LEASE_KEY, token)
    .catch(() => null);
}

/** Is any re-check waiting (cheap: the dispatcher asks before it starts the run)? */
export async function redoPending(): Promise<boolean> {
  const r = await db
    .prepare(
      `SELECT 1 AS x FROM tiktok_recon_redo
        WHERE done_at IS NULL AND (tried_at IS NULL OR tried_at < now() - make_interval(mins => ?)) LIMIT 1`
    )
    .get(REDO_RETRY_MIN);
  return !!r;
}

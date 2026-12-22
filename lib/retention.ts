import db from "@/lib/db";
import { getSetting, setSetting } from "@/lib/settings";
import { addIncident, atLeast, currentLevel } from "@/lib/dbHealth";
import { KEEP_DAYS } from "@/lib/retentionWindows";

/**
 * Night clean-up of old creative rows — the full sync dispatcher's history slot (every 10 min), 00:00–07:00 MYT.
 *
 *   tiktok_gmv_creative_status_daily  kept KEEP_DAYS.status days   (snap_date)
 *   tiktok_gmv_creative_daily         kept KEEP_DAYS.creative days (stat_date)
 *
 * One table at a time; per brand, oldest dates first, BATCH rows per DELETE (by the (brand_user_id, date) index),
 * PAUSE_MS between batches. A slot is skipped at database level amber or worse (lib/dbHealth.ts) and the work
 * resumes in the next slot. Plain VACUUM (ANALYZE) on a table after ≥ VACUUM_MIN rows were removed from it in one
 * night, in a slot of its own and only at level green. Never VACUUM FULL or a rewrite.
 * One incident line per night (rows removed, time taken, vacuum) in admin → Semakan Data → Kesihatan sistem.
 *
 * REAL_BRANDS: false until the owner confirms the Supabase backup — until then only demo rows are removed.
 */
export const RETENTION = {
  BATCH: 5_000,
  PAUSE_MS: 2_000,
  VACUUM_MIN: 50_000,
  /** Most time the deletes may take in one slot. */
  SLOT_MS: 15_000,
  /** A vacuum needs this much of the slot left (the server's statement_timeout is 30 s). */
  VACUUM_MS: 28_000,
  NIGHT_FROM_H: 0,
  NIGHT_TO_H: 7,
  REAL_BRANDS: false,
  TABLES: [
    { table: "tiktok_gmv_creative_status_daily", col: "snap_date", days: KEEP_DAYS.status },
    { table: "tiktok_gmv_creative_daily", col: "stat_date", days: KEEP_DAYS.creative },
  ],
} as const;

type State = {
  night: string;
  /** Next table to clean (index into TABLES); TABLES.length = deletes finished. */
  ti: number;
  removed: Record<string, number>;
  /** Tables waiting for their vacuum, and how each one went. */
  vacuum_due: string[];
  vacuum: Record<string, string>;
  ms: number;
  skipped: number;
  error: string | null;
  done: boolean;
};

const KEY = "retention_state";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function addDays(date: string, n: number): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

/** The first date kept for a window (rows dated before it go). */
export const keepFrom = (today: string, days: number) => addDays(today, -(days - 1));

const fresh = (night: string): State => ({
  night, ti: 0, removed: {}, vacuum_due: [], vacuum: {}, ms: 0, skipped: 0, error: null, done: false,
});

async function load(): Promise<State | null> {
  try {
    const raw = await getSetting(KEY);
    return raw ? (JSON.parse(raw) as State) : null;
  } catch {
    return null;
  }
}
const save = (s: State) => setSetting(KEY, JSON.stringify(s)).catch(() => null);

async function report(s: State, finished: boolean) {
  const total = Object.values(s.removed).reduce((a, b) => a + b, 0);
  const parts = RETENTION.TABLES.map(
    (t) => `${t.table} (${t.days} hari): ${(s.removed[t.table] ?? 0).toLocaleString("en-US")}${s.vacuum[t.table] ? `, vacuum ${s.vacuum[t.table]}` : ""}`
  );
  await addIncident(
    "retention",
    `Pembersihan data malam ${s.night}: ${total.toLocaleString("en-US")} baris dibuang${finished ? "" : " (tidak selesai)"}`,
    {
      detail: [
        ...parts,
        `${Math.round(s.ms / 1000)} s`,
        s.skipped ? `${s.skipped} slot ditangguh (pangkalan data sibuk)` : "",
        s.error ? `ralat: ${s.error}` : "",
        RETENTION.REAL_BRANDS ? "" : "brand sebenar: OFF (data demo sahaja)",
      ].filter(Boolean).join(" · "),
      data: s,
    }
  );
}

export type RetentionResult = { retention: string; night?: string; removed?: number; ms?: number; error?: string };

/** One slot of the night clean-up. budgetMs = what this slot may still spend. null outside the night window. */
export async function runRetention(budgetMs: number): Promise<RetentionResult | null> {
  const now = new Date(Date.now() + 8 * 3600_000);
  const h = now.getUTCHours();
  if (h < RETENTION.NIGHT_FROM_H || h >= RETENTION.NIGHT_TO_H) return null;
  const night = now.toISOString().slice(0, 10);

  let s = await load();
  // Last night ran out of time: its line still goes in.
  if (s && s.night !== night && !s.done) await report(s, false);
  if (!s || s.night !== night) s = fresh(night);
  if (s.done) return { retention: "done", night };
  if (atLeast(await currentLevel(), "amber")) {
    s.skipped++;
    await save(s);
    return { retention: "skipped: db busy", night };
  }

  const t0 = Date.now();
  let removedNow = 0;
  try {
    // A vacuum takes the slot to itself.
    if (s.vacuum_due.length) {
      if (budgetMs < RETENTION.VACUUM_MS + 2_000) return { retention: "vacuum waits for a longer slot", night };
      const table = s.vacuum_due[0];
      const v0 = Date.now();
      try {
        await db.maintenance(`VACUUM (ANALYZE) ${table}`, RETENTION.VACUUM_MS);
        s.vacuum[table] = `${Math.round((Date.now() - v0) / 1000)} s`;
      } catch (e: any) {
        s.vacuum[table] = `tidak selesai (${String(e?.code || e?.message || e).slice(0, 40)}); autovacuum akan menyambung`;
      }
      s.vacuum_due.shift();
    } else {
      const end = t0 + Math.min(RETENTION.SLOT_MS, budgetMs);
      const brands = (await db.prepare("SELECT id FROM users WHERE role = 'brand' ORDER BY id").all<{ id: number }>()).map((r) => r.id);
      outer: while (s.ti < RETENTION.TABLES.length) {
        const t = RETENTION.TABLES[s.ti];
        const from = keepFrom(night, t.days);
        for (const bid of brands) {
          for (;;) {
            if (Date.now() + 2_500 > end) break outer;
            const r = await db
              .prepare(
                `DELETE FROM ${t.table} WHERE ctid IN (
                   SELECT ctid FROM ${t.table}
                    WHERE brand_user_id = ? AND ${t.col} < ?::date ${RETENTION.REAL_BRANDS ? "" : "AND demo"}
                    ORDER BY ${t.col} LIMIT ${RETENTION.BATCH})`
              )
              .run(bid, from);
            s.removed[t.table] = (s.removed[t.table] ?? 0) + r.changes;
            removedNow += r.changes;
            if (r.changes < RETENTION.BATCH) break;
            await sleep(RETENTION.PAUSE_MS);
            if (atLeast(await currentLevel(), "amber")) break outer;
          }
        }
        // This table is clean for tonight.
        if ((s.removed[t.table] ?? 0) >= RETENTION.VACUUM_MIN) s.vacuum_due.push(t.table);
        s.ti++;
      }
    }
    if (s.ti >= RETENTION.TABLES.length && !s.vacuum_due.length) s.done = true;
  } catch (e: any) {
    const msg = String(e?.code || e?.message || e).slice(0, 160);
    // First error of the night goes in the line; the next slot tries again.
    s.error = s.error ?? msg;
    s.ms += Date.now() - t0;
    await save(s);
    return { retention: "error", night, error: msg };
  }
  s.ms += Date.now() - t0;
  await save(s);
  if (s.done) await report(s, true);
  return { retention: s.done ? "finished" : "in progress", night, removed: removedNow, ms: Date.now() - t0 };
}

import db from "@/lib/db";
import { addIncident } from "@/lib/dbHealth";
import { waPending } from "@/lib/liveWaReport";
import { reportDayState } from "@/lib/ttLimit";
import { outboxStallCheck } from "@/lib/waOutbox";

/**
 * Self-healing (22 Dec 2026), run by the full-sync dispatcher (app/api/cron/tiktok-sync) at minutes 6, 16, 26…
 * (clear of the :00 / :30 WhatsApp slots and of the :x0 housekeeping). Every action is an incident in
 * admin → Semakan Data → Kesihatan sistem; nothing here messages anyone (owner: bell + page only).
 *
 *  - stale locks: a sync lock reaching further ahead than any job takes (they are 2 min) is released;
 *  - stuck sync: a connection more than WATCHDOG.STUCK_LATE_MIN behind its schedule ("Lewat dari jadual",
 *    = time since its last sync − its cadence) and not locked goes to the front of this run's jobs;
 *  - missed WhatsApp slot: a report time still unclaimed WATCHDOG.WA_LATE_S after it, inside its window, gets
 *    one extra run of the WhatsApp cron (its last_slot claim keeps it to one send) — once per slot;
 *  - account WhatsApp outbox cron (/api/cron/wa-outbox): a message due ≥ 15 min ago (or stuck in 'sending')
 *    while its cron_heartbeat ('outbox:…') is ≥ 5 min old → red 'heal_fail' incident, at most hourly
 *    (lib/waOutbox.ts outboxStallCheck). No extra run: the incident is the signal.
 */
export const WATCHDOG = {
  STUCK_LATE_MIN: 15,
  /** Still this late at the next check → incident needing a look (admin bell). */
  STUCK_ALERT_MIN: 45,
  MAX_REQUEUE: 2,
  WA_LATE_S: 180,
  /** A lock this far ahead is not from a running job. */
  STALE_LOCK_MIN: 5,
} as const;

/**
 * GMV Max full-sync cadence per connection (alias `c`, `?` = minutes while a LIVE is on air). The one copy:
 * the dispatcher's queue (dueFull) and the lateness below both use it.
 */
export const ADS_CADENCE_SQL = `CASE
                  WHEN c.demo THEN interval '8 minutes'
                  WHEN EXISTS (SELECT 1 FROM tiktok_live_rooms r
                                WHERE r.brand_user_id = c.brand_user_id AND NOT r.demo AND r.live_status = 'ONGOING'
                                  AND r.launched_at >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '12 hours')
                    OR EXISTS (SELECT 1 FROM tiktok_shop_lives s
                                WHERE s.brand_user_id = c.brand_user_id AND NOT s.demo AND s.ended_at IS NULL
                                  AND s.stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1
                                  AND s.started_at >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '12 hours')
                    THEN make_interval(mins => ?::int)
                  WHEN c.last_change_at > now() - interval '30 minutes' THEN interval '15 minutes'
                  WHEN EXTRACT(HOUR FROM now() AT TIME ZONE 'Asia/Kuala_Lumpur') < 7 THEN interval '60 minutes'
                  ELSE interval '30 minutes' END`;
export const SHOP_CADENCE = "interval '8 minutes'";

export type Late = { src: "ads" | "shop"; bid: number; brand: string; late_min: number; locked: boolean; demo: boolean; last_sync: string | null };

/** "Lewat dari jadual (minit)" for every connection, latest first. Negative = not due yet. */
export async function lateness(onAirMin: number): Promise<Late[]> {
  const rows = await db
    .prepare(
      `SELECT x.src, x.bid, COALESCE(u.name, x.bid::text) AS brand, x.late_min, x.locked, x.demo,
              to_char(x.last_sync_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS last_sync
         FROM (
           SELECT 'ads' AS src, c.brand_user_id AS bid, c.demo, c.last_sync_at,
                  (c.sync_lock_until IS NOT NULL AND c.sync_lock_until > now()) AS locked,
                  FLOOR(EXTRACT(EPOCH FROM (now() - c.last_sync_at) - (${ADS_CADENCE_SQL})) / 60)::int AS late_min
             FROM tiktok_ads_connections c
            WHERE (c.demo OR c.access_token_enc IS NOT NULL) AND c.last_sync_at IS NOT NULL
           UNION ALL
           SELECT 'shop', s.brand_user_id, s.demo, s.last_sync_at,
                  (s.sync_lock_until IS NOT NULL AND s.sync_lock_until > now()),
                  FLOOR(EXTRACT(EPOCH FROM (now() - s.last_sync_at) - ${SHOP_CADENCE}) / 60)::int
             FROM tiktok_shop_connections s
            WHERE (s.demo OR s.access_token_enc IS NOT NULL) AND s.last_sync_at IS NOT NULL) x
         LEFT JOIN users u ON u.id = x.bid
        ORDER BY x.late_min DESC, x.src, x.bid`
    )
    .all<Late>(onAirMin);
  return rows.map((r) => ({ ...r, bid: Number(r.bid), late_min: Number(r.late_min) }));
}

/** Release sync locks that reach further ahead than any job holds them. */
async function releaseStaleLocks(): Promise<number> {
  let n = 0;
  for (const t of ["tiktok_ads_connections", "tiktok_shop_connections"] as const) {
    const rows = await db
      .prepare(
        `UPDATE ${t} SET sync_lock_until = NULL
          WHERE sync_lock_until > now() + make_interval(mins => ?) RETURNING brand_user_id`
      )
      .all<{ brand_user_id: number }>(WATCHDOG.STALE_LOCK_MIN)
      .catch(() => []);
    n += rows.length;
    if (rows.length)
      await addIncident("heal", `Kunci sync basi dilepaskan (${t === "tiktok_ads_connections" ? "GMV Max" : "Seller Center"})`, {
        detail: `Brand ${rows.map((r) => r.brand_user_id).join(", ")}`, data: { table: t, brands: rows.map((r) => Number(r.brand_user_id)) },
      });
  }
  return n;
}

/** Seen recently (dedupes repeated incidents for one brand / slot). */
async function seen(kind: string, key: string, minutes: number): Promise<boolean> {
  const r = await db
    .prepare(`SELECT 1 AS x FROM system_incidents WHERE kind = ? AND data->>'key' = ? AND at > now() - make_interval(mins => ?) LIMIT 1`)
    .get<{ x: number }>(kind, key, minutes)
    .catch(() => ({ x: 1 }));
  return !!r;
}

/**
 * Connections far behind schedule: up to MAX_REQUEUE go to the front of the dispatcher's jobs this run.
 * GMV Max connections are left alone while the daily guard has paused that lane (late on purpose).
 */
async function stuckJobs(onAirMin: number): Promise<{ src: "ads" | "shop"; bid: number }[]> {
  const late = (await lateness(onAirMin).catch(() => [] as Late[]))
    .filter((r) => !r.demo && !r.locked && r.late_min >= WATCHDOG.STUCK_LATE_MIN);
  if (!late.length) return [];
  const paused = (await reportDayState().catch(() => null))?.paused ?? false;
  const pick = late.filter((r) => !(paused && r.src === "ads")).slice(0, WATCHDOG.MAX_REQUEUE);
  for (const r of pick) {
    const key = `${r.src}:${r.bid}`;
    const src = r.src === "ads" ? "GMV Max" : "Seller Center";
    if (r.late_min >= WATCHDOG.STUCK_ALERT_MIN && !(await seen("heal_fail", key, 60)))
      await addIncident("heal_fail", `Sync masih lewat: ${r.brand} (${src}) ${r.late_min} min`, {
        level: "red", detail: `Sync terakhir ${r.last_sync ?? "—"} MYT. Didahulukan semula; semak Kesihatan Sync brand ini jika berterusan.`,
        data: { key, late_min: r.late_min },
      });
    else if (!(await seen("heal", key, 30)))
      await addIncident("heal", `Sync lewat didahulukan: ${r.brand} (${src}) ${r.late_min} min`, {
        detail: `Sync terakhir ${r.last_sync ?? "—"} MYT.`, data: { key, late_min: r.late_min },
      });
  }
  return pick.map((r) => ({ src: r.src, bid: r.bid }));
}

/** Report times still unclaimed WA_LATE_S after they fell due, not retried yet (claims the retry). */
async function missedWaSlots(): Promise<{ id: number; slot: string; late_s: number }[]> {
  const out: { id: number; slot: string; late_s: number }[] = [];
  for (const p of await waPending().catch(() => [])) {
    if (p.late_s < WATCHDOG.WA_LATE_S) continue;
    const key = `${p.id}|${p.slot}`;
    if (await seen("wa_retry", key, 24 * 60)) continue;
    await addIncident("wa_retry", `Report WhatsApp lewat ${Math.round(p.late_s / 60)} min — cron WhatsApp dijalankan semula`, {
      detail: `Report #${p.id} (brand ${p.bid}), slot ${p.slot.slice(11, 16)} MYT${p.final ? " (TAMAT)" : ""}. Satu cubaan sahaja; tuntutan slot elak hantar dua kali.`,
      data: { key, id: p.id, bid: p.bid, slot: p.slot, late_s: p.late_s },
    });
    out.push({ id: p.id, slot: p.slot, late_s: p.late_s });
  }
  return out;
}

/** One watchdog pass: stale locks, stuck syncs (returned to run first), missed WhatsApp slots (retry wanted), the outbox cron. */
export async function watchdogPass(
  onAirMin: number
): Promise<{ released: number; requeue: { src: "ads" | "shop"; bid: number }[]; wa: number[]; outbox: { stalled: boolean; waiting: number; stuck: number } | null }> {
  const released = await releaseStaleLocks().catch(() => 0);
  const requeue = await stuckJobs(onAirMin).catch(() => []);
  const wa = await missedWaSlots().catch(() => []);
  const outbox = await outboxStallCheck().catch(() => null);
  return { released, requeue, wa: [...new Set(wa.map((w) => w.id))], outbox };
}

/** After the extra WhatsApp run: did each retried slot get claimed? (incident with the outcome) */
export async function waRetryOutcome(ids: number[]): Promise<void> {
  if (!ids.length) return;
  const pending = new Set((await waPending().catch(() => [])).map((p) => p.id));
  for (const id of ids)
    if (pending.has(id))
      await addIncident("heal_fail", `Report WhatsApp #${id} masih belum dihantar selepas cubaan semula`, {
        level: "red", detail: "Semak tab Profil → Report WhatsApp brand ini (sambungan peranti / group).", data: { key: `wa:${id}` },
      });
}

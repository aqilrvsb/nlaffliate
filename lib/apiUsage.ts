import db from "@/lib/db";
import { GROUPS, TT_LIMITS, baseConfig, fuseOverrides, groupConfig, reportLimits } from "@/lib/ttLimit";

/**
 * TikTok API usage vs TikTok's limits (admin → Semakan Data → "Penggunaan API").
 *
 *  - Daily summary (tt_usage_daily, one row per MYT day × group, kept for good): calls, peak
 *    minute, p95 minute (of minutes with calls), average per minute while LIVE pulls run, the
 *    official limit and our fuse, TikTok refusals (40100 / 429), fuse give-ups and minutes in
 *    which a call waited > 30 s. Rolled up from tiktok_api_calls + tt_rate_stats (14 days raw).
 *  - Owner alert (tt_limit_alerts, one open per group): "Had API TikTok hampir penuh" (+ "— pertimbang
 *    mohon tahap Premium" while the rate tier is not premium) when, in the last hour, a group had ≥ 5
 *    minutes at ≥ 90% of TikTok's limit, a refusal from TikTok in a BUSY minute (the group sent ≥ 50% of
 *    its limit that minute), or a call our fuse held > 30 s or gave up on. A refusal in a quiet minute is
 *    TikTok limiting one ad account / shop ("Request too frequent."), not the app's limit — the same test
 *    lowerFuse uses (lib/ttLimit.ts) — so it is shown as an info line and never opens or refreshes the
 *    alert. Shop has no known app-wide figure: its refusals are always per shop. limit_min follows the
 *    current tier on every refresh. It closes by itself after 24 h without a new trigger.
 */

export type UsageGroup = "ads:app" | "ads:report" | "shop";
export const USAGE_GROUPS: { grp: UsageGroup; label: string; limitMin: number | null }[] = [
  { grp: "ads:app", label: "Marketing API (semua)", limitMin: TT_LIMITS.app.perMin },
  { grp: "ads:report", label: "/gmv_max/report/get/", limitMin: TT_LIMITS.report.perMin }, // the tier's figure: limitOf()
  { grp: "shop", label: "Shop API", limitMin: null },
];
const REPORT = "/gmv_max/report/get/";
/** TikTok's per-minute limit for a group now (the report endpoint follows the rate tier). */
async function limitOf(g: UsageGroup, fallback: number | null): Promise<number | null> {
  return g === "ads:report" ? (await reportLimits()).perMin : fallback;
}
/** Which limiter groups (tt_rate_stats) and call rows (tiktok_api_calls) belong to a usage group. */
const STAT_GROUPS: Record<UsageGroup, string[]> = {
  "ads:app": ["ads:report", "ads:other", "ads:write"],
  "ads:report": ["ads:report"],
  shop: ["shop:analytics"],
};
const callFilter = (g: UsageGroup) =>
  g === "ads:app" ? "api = 'ads'" : g === "ads:report" ? `api = 'ads' AND endpoint = '${REPORT}'` : "api = 'shop'";

async function fuseMin(g: UsageGroup): Promise<number> {
  if (g === "ads:report") return (await groupConfig("ads:report")).perMin;
  if (g === "ads:app") {
    let n = 0;
    for (const k of STAT_GROUPS["ads:app"]) n += (await groupConfig(k)).perMin;
    return n;
  }
  return GROUPS["shop:analytics"].perMin;
}

export type DayUsage = {
  day: string; grp: UsageGroup; calls: number; active_min: number; peak_min: number; p95_min: number;
  avg_live_min: number | null; limit_min: number; fuse_min: number; refusals: number; giveups: number; waits30: number;
};

/** One MYT day [from, to) for one group. */
async function usageBetween(g: UsageGroup, from: string, to: string): Promise<Omit<DayUsage, "day" | "grp" | "limit_min" | "fuse_min">> {
  const r = await db
    .prepare(
      `WITH m AS (
         SELECT minute, SUM(n)::int AS n, SUM(limited)::int AS lim, bool_or(lane = 'live') AS live
           FROM tiktok_api_calls WHERE ${callFilter(g)} AND minute >= ?::timestamptz AND minute < ?::timestamptz
          GROUP BY minute)
       SELECT COALESCE(SUM(n), 0)::int AS calls, COUNT(*)::int AS active_min, COALESCE(MAX(n), 0)::int AS peak_min,
              COALESCE(percentile_disc(0.95) WITHIN GROUP (ORDER BY n), 0)::int AS p95_min,
              (AVG(n) FILTER (WHERE live))::float8 AS avg_live_min, COALESCE(SUM(lim), 0)::int AS refusals
         FROM m`
    )
    .get<any>(from, to);
  const s = await db
    .prepare(
      `SELECT COALESCE(SUM(drops), 0)::int AS giveups, COUNT(*) FILTER (WHERE max_wait_ms > 30000)::int AS waits30
         FROM tt_rate_stats WHERE grp = ANY(?::text[]) AND minute >= ?::timestamptz AND minute < ?::timestamptz`
    )
    .get<any>(STAT_GROUPS[g], from, to);
  return {
    calls: Number(r?.calls) || 0, active_min: Number(r?.active_min) || 0, peak_min: Number(r?.peak_min) || 0,
    p95_min: Number(r?.p95_min) || 0, avg_live_min: r?.avg_live_min == null ? null : Math.round(Number(r.avg_live_min) * 10) / 10,
    refusals: Number(r?.refusals) || 0, giveups: Number(s?.giveups) || 0, waits30: Number(s?.waits30) || 0,
  };
}

const mytDay = (offset = 0) => new Date(Date.now() + 8 * 3600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const dayStart = (d: string) => `${d}T00:00:00+08:00`;
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

async function dayUsage(g: UsageGroup, day: string): Promise<DayUsage> {
  const u = await usageBetween(g, dayStart(day), dayStart(nextDay(day)));
  const def = USAGE_GROUPS.find((x) => x.grp === g)!;
  return { day, grp: g, ...u, limit_min: (await limitOf(g, def.limitMin)) ?? 0, fuse_min: await fuseMin(g) };
}

/** Store every finished MYT day of the last 13 that has raw data and no summary yet. */
export async function rollupUsage(): Promise<void> {
  const have = new Set(
    (await db.prepare("SELECT to_char(day, 'YYYY-MM-DD') || '|' || grp AS k FROM tt_usage_daily WHERE day >= ?::date").all<{ k: string }>(mytDay(-13)))
      .map((r) => r.k));
  const first = await db.prepare("SELECT to_char(MIN(minute) AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD') AS d FROM tiktok_api_calls").get<{ d: string | null }>();
  for (let i = 13; i >= 1; i--) {
    const day = mytDay(-i);
    // A day whose start predates the raw data would be partial: skip it.
    if (!first?.d || day <= first.d) continue;
    for (const { grp } of USAGE_GROUPS) {
      if (have.has(`${day}|${grp}`)) continue;
      const u = await dayUsage(grp, day);
      await db
        .prepare(
          `INSERT INTO tt_usage_daily (day, grp, calls, active_min, peak_min, p95_min, avg_live_min, limit_min, fuse_min, refusals, giveups, waits30)
           VALUES (?::date, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (day, grp) DO NOTHING`
        )
        .run(day, grp, u.calls, u.active_min, u.peak_min, u.p95_min, u.avg_live_min, u.limit_min, u.fuse_min, u.refusals, u.giveups, u.waits30);
    }
  }
}

/** Last 14 days (stored) + today so far (live), per group. */
export async function usageReport(): Promise<{ days: DayUsage[]; today: DayUsage[] }> {
  const days = await db
    .prepare(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, grp, calls, active_min, peak_min, p95_min, avg_live_min::float8 AS avg_live_min,
              limit_min, fuse_min, refusals, giveups, waits30
         FROM tt_usage_daily WHERE day >= ?::date ORDER BY day DESC, grp`
    )
    .all<DayUsage>(mytDay(-14));
  const today: DayUsage[] = [];
  for (const { grp } of USAGE_GROUPS) today.push(await dayUsage(grp, mytDay(0)));
  return { days, today };
}

/* ── Owner alert ─────────────────────────────────────────────────── */

export const LIMIT_ALERT_TITLE = "Had API TikTok hampir penuh — pertimbang mohon tahap Premium";
const NEAR = 0.9;
const NEAR_MINUTES = 5;
/** A refusal counts toward the alert only in a minute in which the group sent at least this share of its limit. */
const BUSY = 0.5;
/** The alert title for the current rate tier. */
export function limitAlertTitle(tier: string): string {
  return tier === "premium" ? "Had API TikTok hampir penuh" : LIMIT_ALERT_TITLE;
}

async function windowStats(g: UsageGroup, sinceSql: string, limitMin: number | null) {
  const near = limitMin ? Math.ceil(limitMin * NEAR) : null;
  const r = await db
    .prepare(
      `WITH m AS (SELECT minute, SUM(n)::int AS n FROM tiktok_api_calls WHERE ${callFilter(g)} AND minute >= ${sinceSql} GROUP BY minute)
       SELECT COALESCE(MAX(n), 0)::int AS peak, COUNT(*) FILTER (WHERE ?::int IS NOT NULL AND n >= ?::int)::int AS m90 FROM m`
    )
    .get<{ peak: number; m90: number }>(near, near);
  // Refusals: for the app group, the report endpoint's own refusals belong to its own alert. "busy" = in a
  // minute in which the whole group sent ≥ BUSY of its limit (the app limit is near); the rest = one account.
  const own = g === "ads:app" ? `endpoint <> '${REPORT}'` : "true";
  const busyAt = limitMin ? Math.ceil(limitMin * BUSY) : null;
  const ref = await db
    .prepare(
      `WITH m AS (SELECT minute, SUM(n)::int AS n, COALESCE(SUM(limited) FILTER (WHERE ${own}), 0)::int AS lim,
                         string_agg(DISTINCT endpoint, ', ') FILTER (WHERE limited > 0 AND ${own}) AS eps
                    FROM tiktok_api_calls WHERE ${callFilter(g)} AND minute >= ${sinceSql} GROUP BY minute)
       SELECT COALESCE(SUM(lim) FILTER (WHERE ?::int IS NOT NULL AND n >= ?::int), 0)::int AS busy,
              COALESCE(SUM(lim), 0)::int AS n, string_agg(eps, ', ') FILTER (WHERE lim > 0) AS eps FROM m`
    )
    .get<{ busy: number; n: number; eps: string | null }>(busyAt, busyAt);
  const eps = ref?.eps ? [...new Set(ref.eps.split(", "))].sort().join(", ") : null;
  const fz = await db
    .prepare(
      // Live/UI + regular sync only (tier ≤ 1): history/repair work gives up by design when its time
      // budget ends — that is scheduling, not the limit being full.
      `SELECT (COALESCE(SUM(drops), 0) + COUNT(*) FILTER (WHERE max_wait_ms > 30000))::int AS n
         FROM tt_rate_stats WHERE grp = ANY(?::text[]) AND tier <= 1 AND minute >= ${sinceSql}`
    )
    .get<{ n: number }>(g === "ads:app" ? ["ads:other", "ads:write"] : STAT_GROUPS[g]);
  const busy = Number(ref?.busy) || 0;
  return {
    peak: Number(r?.peak) || 0, m90: Number(r?.m90) || 0, refusals: busy, acctRefusals: Math.max(0, (Number(ref?.n) || 0) - busy),
    endpoints: eps, fuse: Number(fz?.n) || 0,
  };
}

/** Every dispatcher run (~2 min): open / refresh / close the owner alert per group. Best-effort. */
export async function evaluateApiLimits(): Promise<void> {
  try {
    for (const { grp, limitMin: lm } of USAGE_GROUPS) {
      const limitMin = await limitOf(grp, lm);
      const w = await windowStats(grp, "now() - interval '60 minutes'", limitMin);
      const hit = w.m90 >= NEAR_MINUTES || w.refusals > 0 || w.fuse > 0;
      const open = await db
        .prepare("SELECT id, opened_at::text AS opened_at, last_seen_at::text AS last_seen_at FROM tt_limit_alerts WHERE grp = ? AND resolved_at IS NULL")
        .get<{ id: number; opened_at: string; last_seen_at: string }>(grp);
      if (!open && !hit) continue;
      if (!open) {
        await db
          .prepare(
            `INSERT INTO tt_limit_alerts (grp, peak_min, limit_min, minutes_90, refusals, fuse_events, endpoints)
             VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (grp) WHERE resolved_at IS NULL DO NOTHING`
          )
          .run(grp, w.peak, limitMin ?? 0, w.m90, w.refusals, w.fuse, w.endpoints);
        continue;
      }
      if (!hit && Date.now() - Date.parse(open.last_seen_at) > 24 * 3600_000) {
        await db.prepare("UPDATE tt_limit_alerts SET resolved_at = now() WHERE id = ?").run(open.id);
        continue;
      }
      // Totals since the hour before it opened (≤ 7 days back).
      const since = `GREATEST(?::timestamptz - interval '60 minutes', now() - interval '7 days')`;
      const all = await windowStats(grp, since.replace("?", `'${new Date(open.opened_at).toISOString()}'`), limitMin);
      await db
        .prepare(
          `UPDATE tt_limit_alerts SET peak_min = ?, limit_min = ?, minutes_90 = ?, refusals = ?, fuse_events = ?, endpoints = COALESCE(?, endpoints),
                  last_seen_at = CASE WHEN ? THEN now() ELSE last_seen_at END
            WHERE id = ?`
        )
        .run(all.peak, limitMin ?? 0, all.m90, all.refusals, all.fuse, all.endpoints, hit, open.id);
    }
  } catch {
    /* best-effort */
  }
}

export type LimitAlert = {
  id: number; grp: string; label: string; opened: string; last_seen: string; resolved: string | null;
  peak_min: number; limit_min: number; minutes_90: number; refusals: number; fuse_events: number; endpoints: string | null;
  /** The title for the current rate tier (no "mohon Premium" once premium). */
  title: string;
  /** Open alerts: refusals since it opened in quiet minutes (one ad account / shop limited, not the app). */
  acct_refusals: number;
};
export async function limitAlerts(days = 30): Promise<LimitAlert[]> {
  const rows = await db
    .prepare(
      `SELECT id, grp, to_char(opened_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS opened,
              to_char(last_seen_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS last_seen,
              to_char(resolved_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS resolved,
              peak_min, limit_min, minutes_90, refusals, fuse_events, endpoints
         FROM tt_limit_alerts WHERE resolved_at IS NULL OR opened_at > now() - make_interval(days => ?)
        ORDER BY resolved_at IS NULL DESC, opened_at DESC LIMIT 50`
    )
    .all<Omit<LimitAlert, "label" | "title" | "acct_refusals">>(days)
    .catch(() => [] as Omit<LimitAlert, "label" | "title" | "acct_refusals">[]);
  const title = limitAlertTitle((await reportLimits().catch(() => null))?.tier ?? "");
  const out: LimitAlert[] = [];
  for (const r of rows) {
    const g = USAGE_GROUPS.find((x) => x.grp === r.grp);
    let acct = 0;
    if (!r.resolved && g) {
      const since = `GREATEST('${new Date(`${r.opened.replace(" ", "T")}:00+08:00`).toISOString()}'::timestamptz - interval '60 minutes', now() - interval '7 days')`;
      acct = (await windowStats(g.grp, since, await limitOf(g.grp, g.limitMin)).catch(() => null))?.acctRefusals ?? 0;
    }
    out.push({ ...r, label: g?.label ?? r.grp, title, acct_refusals: acct });
  }
  return out;
}
export async function openLimitAlertCount(): Promise<number> {
  const r = await db.prepare("SELECT COUNT(*)::int AS n FROM tt_limit_alerts WHERE resolved_at IS NULL").get<{ n: number }>().catch(() => null);
  return r?.n ?? 0;
}

/** Current fuses for the card. */
export async function fuseStatus() {
  const ov = await fuseOverrides();
  const out: { grp: string; perMin: number; perSec: number; base: { perMin: number; perSec: number }; override: { at: string; why: string } | null }[] = [];
  for (const k of ["ads:report", "ads:other", "ads:write", "shop:analytics"]) {
    const g = await groupConfig(k);
    const o = ov[k];
    const b = await baseConfig(k);
    out.push({ grp: k, perMin: g.perMin, perSec: g.perSec, base: { perMin: b.perMin, perSec: b.perSec }, override: o ? { at: o.at, why: o.why } : null });
  }
  return out;
}

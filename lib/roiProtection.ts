import db from "@/lib/db";
import { adsWriteModeFor } from "@/lib/adsWrite";
import { NO_COUNTS, type ProtCounts } from "@/lib/roiProtectionRules";

/**
 * Today's ROI-protection counters per GMV Max campaign, from our own audit log (ads_write_audit)
 * plus TikTok's change log (ads_tt_changelog, lib/adsChangelog.ts): changes made directly in TikTok
 * Ads Manager or by another tool. Our own app's entries in TikTok's log are skipped (already counted).
 * "Today" is the ad account's time zone (TikTok's rule), falling back to Malaysia time.
 * In dry_run the app counters come from rehearsals (nothing reached TikTok) — callers label that;
 * TikTok's log is always real.
 * topups: today's budget increases sent through the app (our audit only — the LIVE card's top-up limit).
 */
export type ProtDay = { counts: ProtCounts; lastRoiChange: string | null; calmUntil: string | null; tz: string; today: string; external: number; topups: number };

const FALLBACK_TZ = "Asia/Kuala_Lumpur";

export function localParts(at: Date, tz: string): { day: string; time: string } {
  try {
    const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  } catch {
    return tz === FALLBACK_TZ ? { day: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 16) } : localParts(at, FALLBACK_TZ);
  }
}

export const validTz = (tz: string | null | undefined) => {
  if (!tz) return FALLBACK_TZ;
  try { new Intl.DateTimeFormat("en-CA", { timeZone: tz }); return tz; } catch { return FALLBACK_TZ; }
};

const plusDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Status of audit rows that count in this mode: real writes when live, rehearsals otherwise (demo is always a rehearsal). */
export async function protectionMode(bid: number): Promise<{ status: "ok" | "dry_run"; rehearsal: boolean }> {
  const c = await db.prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?").get<{ demo: boolean }>(bid);
  const rehearsal = !!c?.demo || adsWriteModeFor(bid) !== "live";
  return { status: rehearsal ? "dry_run" : "ok", rehearsal };
}

/** Counters for every campaign of the brand (campaignId null) or one campaign. Campaigns without rows are absent. */
export async function protectionDays(bid: number, campaignId: string | null): Promise<{ days: Map<string, ProtDay>; rehearsal: boolean; tzOf: (adv: string) => string }> {
  const { status, rehearsal } = await protectionMode(bid);
  const tzRows = await db
    .prepare("SELECT advertiser_id, timezone FROM tiktok_ads_links WHERE brand_user_id = ?")
    .all<{ advertiser_id: string; timezone: string | null }>(bid);
  const tzMap = new Map(tzRows.map((r) => [r.advertiser_id, validTz(r.timezone)]));
  const tzOf = (adv: string) => tzMap.get(adv) ?? FALLBACK_TZ;
  const rows = await db
    .prepare(
      `SELECT object_id, advertiser_id, action, at,
              (before->>'roas_bid') AS b, (after->>'roas_bid') AS a, (after->>'operation_status') AS op,
              (before->>'budget') AS bb, (after->>'budget') AS ab
         FROM ads_write_audit
        WHERE brand_user_id = ? AND platform = 'gmv_max' AND status = ? AND action IN ('budget_roi', 'status', 'delete')
          AND at > now() - interval '4 days' AND (?::text IS NULL OR object_id = ?::text)
        ORDER BY at`
    )
    .all<{ object_id: string; advertiser_id: string | null; action: string; at: Date | string; b: string | null; a: string | null; op: string | null; bb: string | null; ab: string | null }>(
      bid, status, campaignId, campaignId);
  const ext = await db
    .prepare(
      `SELECT campaign_id AS object_id, advertiser_id, kind, at, before_num::text AS b, after_num::text AS a
         FROM ads_tt_changelog
        WHERE brand_user_id = ? AND NOT ours AND campaign_id IS NOT NULL AND kind IN ('roi', 'pause', 'delete')
          AND at > now() - interval '4 days' AND (?::text IS NULL OR campaign_id = ?::text)`
    )
    .all<{ object_id: string; advertiser_id: string; kind: string; at: Date | string; b: string | null; a: string | null }>(bid, campaignId, campaignId);
  // One timeline: our app's changes and TikTok's log, oldest first.
  const events = [
    ...rows.map((r) => ({ ...r, ext: false })),
    ...ext.map((r) => ({
      object_id: r.object_id, advertiser_id: r.advertiser_id, at: r.at, b: r.b, a: r.a, ext: true,
      action: r.kind === "roi" ? "budget_roi" : r.kind === "pause" ? "status" : "delete", op: r.kind === "pause" ? "DISABLE" : null,
    })),
  ].sort((x, y) => new Date(x.at).getTime() - new Date(y.at).getTime());
  const days = new Map<string, ProtDay>();
  for (const r of events) {
    const tz = tzOf(r.advertiser_id ?? "");
    const today = localParts(new Date(), tz).day;
    const at = localParts(new Date(r.at), tz);
    let d = days.get(r.object_id);
    if (!d) { d = { counts: { ...NO_COUNTS }, lastRoiChange: null, calmUntil: null, tz, today, external: 0, topups: 0 }; days.set(r.object_id, d); }
    // TikTok's log may not say the new value: still a change.
    const roiChange = r.action === "budget_roi" && (r.ext || (r.a != null && r.a !== r.b));
    if (roiChange) {
      // Best practice: leave a new ROI target for 3 days so TikTok can re-learn.
      d.lastRoiChange = `${at.day} ${at.time}`;
      d.calmUntil = plusDays(at.day, 3);
    }
    if (at.day !== today) continue;
    if (r.ext) d.external += 1;
    // A top-up: our own budget_roi write that raised the daily budget (a row may change budget and ROI together).
    if (!r.ext && r.action === "budget_roi" && "ab" in r) {
      const bb = r.bb == null ? NaN : Number(r.bb), ab = r.ab == null ? NaN : Number(r.ab);
      if (Number.isFinite(bb) && Number.isFinite(ab) && ab > bb) d.topups += 1;
    }
    if (roiChange) {
      const before = r.b == null ? null : Number(r.b);
      const after = r.a == null ? NaN : Number(r.a);
      const raise = before != null && Number.isFinite(before) && Number.isFinite(after) && after > before;
      d.counts = { ...d.counts, changes: d.counts.changes + 1, raises: d.counts.raises + (raise ? 1 : 0), lowers: d.counts.lowers + (raise ? 0 : 1) };
    } else if (r.action === "status" && r.op === "DISABLE") {
      d.counts = { ...d.counts, paused: true };
    } else if (r.action === "delete") {
      d.counts = { ...d.counts, deleted: true };
    }
  }
  // A last change older than 3 days is no longer interesting.
  for (const d of days.values()) if (d.calmUntil && d.calmUntil <= d.today) { d.lastRoiChange = null; d.calmUntil = null; }
  return { days, rehearsal, tzOf };
}

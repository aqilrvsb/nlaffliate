import db from "@/lib/db";

/**
 * Net cost (cost after ad credits) per tiktok_gmv_campaign_daily row, as a SQL expression.
 * TikTok finalises net_cost T+1 (up to ~11 h after the day ends, in the account's time zone): for today it
 * reports 0 and for yesterday a partial figure, while cost keeps rising. Until final, net = cost (net is
 * never above cost, so this never shows a net that is lower only because it is stale). Today and yesterday
 * (MYT) count as not final. Applied only when reading: the raw TikTok net_cost stays in storage, so the
 * final T+1 value takes over by itself. `t` is an optional table alias with its dot, e.g. "d.".
 */
export function netCostSql(t = ""): string {
  return `(CASE WHEN ${t}stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1 THEN ${t}cost ELSE COALESCE(${t}net_cost, ${t}cost) END)`;
}
export const NET_SQL = netCostSql();

/**
 * GMV Max → Laporan: which ad accounts feed the store report ("report subscriptions", as AdRate calls them).
 *
 * Our sync already decides which ad accounts belong to the brand: every tiktok_ads_links row with
 * `selected` (linked to the brand's own shop, currency known). Those are subscribed automatically
 * (source "sambungan"). ads_report_subs only stores what the brand changed on top of that:
 *  - an automatic subscription switched off (enabled = false), or
 *  - an ad account added by hand (source "manual") or later by an Auto Rule (source "rule", P2).
 * A subscription is valid while its ad account is linked and synced; an invalid one brings no data
 * (nothing is synced for it) until it becomes linked, and "Bersihkan tidak sah" removes it.
 * Switching a subscription off only hides that ad account from this report — sync and every other
 * tab are unchanged.
 */

export type SubReason = "other_shop" | "no_store" | "no_shop" | "no_rate" | "unknown" | "gone" | null;
export type SubItem = {
  advertiser_id: string;
  advertiser_name: string | null;
  store_names: string[];
  source: "sambungan" | "manual" | "rule";
  enabled: boolean;
  valid: boolean;
  reason: SubReason;
  last_synced: string | null;
};
export type SubCandidate = { advertiser_id: string; advertiser_name: string | null; reason: SubReason };
export type SubsState = { auto_subscribe: boolean; items: SubItem[]; candidates: SubCandidate[] };

type Link = {
  advertiser_id: string; advertiser_name: string | null; store_id: string; store_name: string | null;
  selected: boolean; link_status: string | null; polled: string | null;
};

const REASONS = new Set(["other_shop", "no_store", "no_shop", "no_rate", "unknown"]);

type Stored = { advertiser_id: string; source: string; enabled: boolean };

/** The brand's ad-account links and its stored subscription rows (two queries; lib/db gates concurrency). */
async function linksAndRows(bid: number): Promise<[Link[], Stored[]]> {
  return Promise.all([
    db
      .prepare(
        `SELECT advertiser_id, advertiser_name, store_id, store_name, selected, link_status, to_char(last_polled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS polled
           FROM tiktok_ads_links WHERE brand_user_id = ?`
      )
      .all<Link>(bid),
    db.prepare("SELECT advertiser_id, source, enabled FROM ads_report_subs WHERE brand_user_id = ?").all<Stored>(bid),
  ]);
}

export async function loadSubs(bid: number): Promise<SubsState> {
  const [links, rows] = await linksAndRows(bid);
  const [pref, synced] = await Promise.all([
    db.prepare("SELECT auto_subscribe FROM ads_report_prefs WHERE brand_user_id = ?").get<{ auto_subscribe: boolean }>(bid),
    db
      .prepare(
        `SELECT advertiser_id, to_char(MAX(synced_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at FROM tiktok_gmv_campaign_daily
          WHERE brand_user_id = ? AND stat_date >= current_date - 7 GROUP BY advertiser_id`
      )
      .all<{ advertiser_id: string; at: string | null }>(bid),
  ]);
  const syncedAt = new Map(synced.map((r) => [r.advertiser_id, r.at]));

  // One entry per ad account (a link row is per ad account × store).
  const byAdv = new Map<string, Link[]>();
  for (const l of links) byAdv.set(l.advertiser_id, [...(byAdv.get(l.advertiser_id) ?? []), l]);
  const stored = new Map(rows.map((r) => [r.advertiser_id, r]));

  const describe = (adv: string) => {
    const ls = byAdv.get(adv) ?? [];
    const on = ls.filter((l) => l.selected);
    const valid = on.length > 0;
    const st = ls.find((l) => l.link_status && REASONS.has(l.link_status))?.link_status ?? null;
    const reason: SubReason = valid ? null : ls.length === 0 ? "gone" : ((st as SubReason) ?? "unknown");
    const polled = ls.map((l) => l.polled).filter(Boolean) as string[];
    const at = [syncedAt.get(adv), ...polled].filter(Boolean).sort().pop() ?? null;
    return {
      advertiser_name: ls[0]?.advertiser_name ?? null,
      store_names: Array.from(new Set(on.map((l) => l.store_name || l.store_id).filter(Boolean))),
      valid, reason, last_synced: valid ? at : null,
    };
  };

  const items: SubItem[] = [];
  const seen = new Set<string>();
  for (const [adv, ls] of byAdv) {
    if (!ls.some((l) => l.selected)) continue;
    const s = stored.get(adv);
    items.push({ advertiser_id: adv, source: (s?.source as SubItem["source"]) ?? "sambungan", enabled: s ? !!s.enabled : true, ...describe(adv) });
    seen.add(adv);
  }
  for (const s of rows) {
    if (seen.has(s.advertiser_id)) continue;
    items.push({ advertiser_id: s.advertiser_id, source: s.source as SubItem["source"], enabled: !!s.enabled, ...describe(s.advertiser_id) });
    seen.add(s.advertiser_id);
  }
  items.sort((a, b) => Number(b.valid) - Number(a.valid) || (a.advertiser_name ?? a.advertiser_id).localeCompare(b.advertiser_name ?? b.advertiser_id));

  const candidates: SubCandidate[] = [];
  for (const adv of byAdv.keys()) {
    if (seen.has(adv)) continue;
    const d = describe(adv);
    candidates.push({ advertiser_id: adv, advertiser_name: d.advertiser_name, reason: d.reason });
  }
  candidates.sort((a, b) => (a.advertiser_name ?? a.advertiser_id).localeCompare(b.advertiser_name ?? b.advertiser_id));

  return { auto_subscribe: pref ? !!pref.auto_subscribe : true, items, candidates };
}

/**
 * What the report reads: ad accounts that are subscribed, switched on and synced (valid) — the same rule as
 * loadSubs (valid = has a selected link; a manual subscription is only valid once linked) — plus the store
 * and ad-account names from the same link rows.
 */
export async function reportScope(bid: number) {
  const [links, rows] = await linksAndRows(bid);
  const off = new Set(rows.filter((r) => !r.enabled).map((r) => r.advertiser_id));
  const advs = Array.from(new Set(links.filter((l) => l.selected && !off.has(l.advertiser_id)).map((l) => l.advertiser_id)));
  const storeNames = new Map<string, string | null>();
  const advNames = new Map<string, string | null>();
  for (const l of links) {
    if (l.selected && l.store_id && !storeNames.get(l.store_id)) storeNames.set(l.store_id, l.store_name);
    if (!advNames.get(l.advertiser_id)) advNames.set(l.advertiser_id, l.advertiser_name);
  }
  return { advs, storeNames, advNames };
}

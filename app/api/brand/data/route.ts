import { dayBoosts, boostsNow } from "@/lib/liveSheet";
import { NextResponse } from "next/server";
import db from "@/lib/db";
import { brandCatalogue, getBrandContext } from "@/lib/brand";
import { isDate, loadBrandBase, prevRange } from "@/lib/brandData";
import { getRates } from "@/lib/fx";
import { affiliateTags, affTag } from "@/lib/affiliateLabels";
import { serverLang, serverT } from "@/lib/i18nServer";
import { aggUsable, brandCached, memoBrand } from "@/lib/brandCache";
import { liveTargets, pairRooms, pairSpend } from "@/lib/brandAgg";
import type { TFn } from "@/lib/i18n";
import { liveAdsGate, livePacing } from "@/lib/livePacing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Brand LIVE room data — ONLY from the TikTok-synced tables. No manual table
 * (bookings, live_results, imports…) ever feeds a Brand number.
 *
 *   ?view=connection          Sambungan: status + ad-account picker
 *   ?view=live                LIVE Sekarang: rooms TikTok reports ONGOING
 *   ?view=report&from=&to=    rooms launched in range (+ previous-period
 *                             totals and each account's TikTok target ROI)
 *
 * The only non-TikTok read is an optional label: if a tt_account_name matches
 * an affiliate's TikTok link handle, the affiliate's name is attached as
 * `affiliate` — display only, never used in any total.
 */

const ROOM_COLS = `
  id, advertiser_id, advertiser_name, store_id, campaign_id, campaign_name, room_id,
  tt_account_name, live_name, live_status, duration, demo,
  to_char(launched_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS launched_at,
  to_char(ended_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS ended_at,
  live_views::float8 AS live_views, cost::float8 AS cost,
  gross_revenue::float8 AS gross_revenue, roi::float8 AS roi, orders,
  to_char(synced_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS synced_at,
  to_char(cost_changed_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD"T"HH24:MI:SS') AS cost_changed_at`;

export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  // LIVE Sekarang (polled) and Sambungan status are always read fresh; the rest are cached per sync stamp.
  const v = new URL(req.url).searchParams.get("view") || "live";
  return v === "live" || v === "connection" ? read(req, bid, t) : brandCached(bid, req, () => read(req, bid, t));
}

async function read(req: Request, bid: number, t: TFn): Promise<Response> {
  const url = new URL(req.url);
  const view = url.searchParams.get("view") || "live";

  const rf = url.searchParams.get("from"), rt = url.searchParams.get("to");
  const range = isDate(rf) && isDate(rt) ? { from: rf, to: rt } : undefined;
  const base =
    view === "connection"
      ? await loadBrandBase(bid, range)
      : await memoBrand(bid, `brandBase|${serverLang()}|${range?.from}|${range?.to}`, () => loadBrandBase(bid, range));

  if (view === "connection") {
    const links = await db
      .prepare(
        `SELECT advertiser_id, advertiser_name, store_id, store_name, gmv_max_available, selected,
                timezone, currency, link_status,
                to_char(access_lost_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS access_lost_at
           FROM tiktok_ads_links WHERE brand_user_id = ?
          ORDER BY selected DESC, (link_status = 'no_rate') DESC, (store_id = '') ASC, advertiser_name, store_name`
      )
      .all(bid);
    // Rooms + spend per ad-account/shop pair: pre-aggregated while it matches the data (lib/brandAgg.ts).
    const agg = await aggUsable(bid);
    const counts = await pairRooms(bid, agg);
    const spend = await pairSpend(bid, agg);
    const shops = await db
      .prepare(
        `SELECT s.shop_id, s.shop_name FROM tiktok_shop_shops s
           JOIN tiktok_shop_connections c ON c.brand_user_id = s.brand_user_id AND c.revoked_at IS NULL
          WHERE s.brand_user_id = ? AND s.selected`
      )
      .all<{ shop_id: string; shop_name: string | null }>(bid);
    const rates = await getRates(bid);
    const catalogue = await brandCatalogue(bid);
    const access_alerts = await import("@/lib/accessAlerts").then((m) => m.openAccessAlerts(bid)).catch(() => []);
    // Rules still off because access was lost / TikTok was disconnected, per engine (the banner links each tab).
    const offRows = await db
      .prepare("SELECT engine, COUNT(*)::int AS n FROM ads_rules WHERE brand_user_id = ? AND NOT enabled AND auto_off_reason IS NOT NULL GROUP BY engine")
      .all<{ engine: string; n: number }>(bid).catch(() => []);
    const rules_off = { gmv_max: offRows.find((r) => r.engine === "gmv_max")?.n ?? 0, ads: offRows.find((r) => r.engine === "ads")?.n ?? 0 };
    return NextResponse.json({
      ...base,
      catalogue, shops, rates, access_alerts, rules_off,
      links: links.map((l: any) => {
        const c = counts.find((x) => x.advertiser_id === l.advertiser_id && x.store_id === l.store_id);
        const sp = spend.find((x) => x.advertiser_id === l.advertiser_id && x.store_id === l.store_id);
        return { ...l, rooms: c?.rooms ?? 0, last_row: c?.last_row ?? null, last_spend: sp?.last_spend ?? null, spend_30d: sp?.spend_30d ?? 0 };
      }),
    });
  }

  let rooms: any[];
  let extra: Record<string, unknown> = {};
  if (view === "live") {
    rooms = await db
      .prepare(
        `SELECT ${ROOM_COLS} FROM tiktok_live_rooms
          WHERE brand_user_id = ? AND live_status = 'ONGOING'
            AND synced_at > now() - interval '45 minutes'
          ORDER BY launched_at`
      )
      .all(bid);
    // When TikTok was last asked (cron, on-air pass or "Muat semula") — the wall's "updated" stamp.
    const p = await db
      .prepare(
        `SELECT to_char(GREATEST(
                  (SELECT GREATEST(pulled_at, shop_pulled_at) FROM brand_live_pulls WHERE brand_user_id = ?),
                  (SELECT last_sync_at FROM tiktok_ads_connections WHERE brand_user_id = ?),
                  (SELECT last_sync_at FROM tiktok_shop_connections WHERE brand_user_id = ?)
                ) AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS at`
      )
      .get<{ at: string | null }>(bid, bid, bid);
    // M8 pacing chips (budget / RM0 / ROI / asset / Max Delivery end): synced data; never blocks the wall.
    const pacing = await livePacing(bid).catch(() => []);
    // "Kawal iklan" on a card with a campaign: the GMV Max write gate (locked = the button says so).
    const ads_gate = pacing.some((x) => x.on_air) ? await liveAdsGate(bid) : null;
    const boosts = rooms.length ? await boostsNow(bid).catch(() => null) : null;
    // The day's budget on the card = the campaign's own + its boosts (owner, 29 Dec 2026: 300 + 200 boost = 500).
    if (boosts?.list.length) {
      const tot = dayBoosts(boosts.list, (id) => pacing.find((x) => x.campaign_id === id)?.bid_type === "NO_BID");
      for (const x of pacing) x.boost_budget = tot.get(x.campaign_id)?.budget ?? 0;
    }
    extra = { pulled_at: p?.at ?? null, pacing, ads_gate, boosts };
  } else if (view === "report") {
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    if (!isDate(from) || !isDate(to) || from > to)
      return NextResponse.json({ error: t("Tarikh tidak sah.") }, { status: 400 });
    rooms = await db
      .prepare(
        `SELECT ${ROOM_COLS} FROM tiktok_live_rooms
          WHERE brand_user_id = ? AND launched_at >= ?::date AND launched_at < (?::date + 1)
          ORDER BY launched_at DESC`
      )
      .all(bid, from, to);
    const [pf, pt] = prevRange(from, to);
    const prev = await db
      .prepare(
        `SELECT COUNT(*)::int AS lives, COALESCE(SUM(live_views), 0)::float8 AS views,
                COALESCE(SUM(cost), 0)::float8 AS spend, COALESCE(SUM(gross_revenue), 0)::float8 AS gmv,
                COALESCE(SUM(orders), 0)::int AS orders
           FROM tiktok_live_rooms
          WHERE brand_user_id = ? AND launched_at >= ?::date AND launched_at < (?::date + 1)`
      )
      .get(bid, pf, pt);
    // TikTok "Target ROI" (roas_bid) of each LIVE account's campaign, latest in range.
    const targets = await liveTargets(bid, to, await aggUsable(bid));
    extra = {
      prev: { from: pf, to: pt, ...(prev as object) },
      targets: Object.fromEntries(targets.map((t) => [t.tt_account_name, t.roas_bid])),
    };
  } else {
    return NextResponse.json({ error: t("View tidak sah.") }, { status: 400 });
  }

  // Accounts are shown by their TikTok name only — no name mapping on the brand side (owner rule);
  // an account linked to a registered affiliate also carries "Name (AFL-…)" (aff).
  const tags = rooms.length ? await affiliateTags() : new Map<string, string>();
  return NextResponse.json({ ...base, ...extra, rooms: rooms.map((r) => ({ ...r, aff: affTag(tags, r.tt_account_name) })) });
}

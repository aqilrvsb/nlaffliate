import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { adsWriteModeFor } from "@/lib/adsWrite";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * IKLAN scope cascade (Authorization → Ad Account → Store), from our own tables only — no TikTok call.
 *  ?for=gmv  GMV Max pages: only accounts matched to the brand's shop (selected, with a store). Without it (Ads pages):
 *            those plus the TTAM-only accounts the brand ticked in Sambungan.
 *  - auths:    the brand's TikTok For Business connection (one per brand).
 *  - accounts: the ad accounts the brand picked in Sambungan (tiktok_ads_links.selected), "Name (ID)".
 *  - stores:   per account, the brand's own shop(s) linked to it (link_status = linked). `eligible` =
 *              TikTok's is_gmv_max_available from /gmv_max/store/list/ at the last account check
 *              (a new GMV Max campaign can be created there). Campaign pages list every linked store;
 *              Create pages list only eligible ones.
 *  - spend7:   per account and per store, GMV Max spend of the last 7 days from our synced rows (no TikTok call) —
 *              the campaign page pre-selects the busiest account/store when the brand has no saved choice.
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const gmvOnly = new URL(req.url).searchParams.get("for") === "gmv";

  const conn = await db
    .prepare(
      `SELECT demo, to_char(connected_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD') AS connected,
              to_char(accounts_checked_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS checked
         FROM tiktok_ads_connections WHERE brand_user_id = ?`
    )
    .get<{ demo: boolean; connected: string | null; checked: string | null }>(bid);

  const rows = conn
    ? await db
        .prepare(
          `SELECT advertiser_id, MAX(advertiser_name) AS advertiser_name, MAX(currency) AS currency, MAX(timezone) AS timezone,
                  COALESCE(json_agg(json_build_object('id', store_id, 'name', store_name, 'eligible', gmv_max_available)
                                    ORDER BY store_name) FILTER (WHERE store_id IS NOT NULL AND link_status = 'linked'), '[]') AS stores
             FROM tiktok_ads_links
            WHERE brand_user_id = ? AND (selected OR ttam_linked)
            GROUP BY advertiser_id
           HAVING NOT ?::boolean OR bool_or(selected AND store_id <> '')
            ORDER BY MAX(advertiser_name), advertiser_id`
        )
        .all<{ advertiser_id: string; advertiser_name: string | null; currency: string | null; timezone: string | null; stores: unknown }>(bid, gmvOnly)
    : [];

  const spendRows = conn && !conn.demo
    ? await db
        .prepare(
          `SELECT advertiser_id, store_id, SUM(cost)::float AS spend
             FROM tiktok_gmv_campaign_daily
            WHERE brand_user_id = ? AND NOT demo AND cost > 0
              AND stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 6
            GROUP BY advertiser_id, store_id`
        )
        .all<{ advertiser_id: string; store_id: string | null; spend: number }>(bid)
        .catch(() => [])
    : [];
  const spendOf = (adv: string, store?: string) =>
    spendRows.filter((s) => s.advertiser_id === adv && (store === undefined || s.store_id === store)).reduce((a, s) => a + Number(s.spend || 0), 0);

  const accounts = rows.map((r) => {
    const raw = typeof r.stores === "string" ? JSON.parse(r.stores) : r.stores;
    // One row per store (an account can be listed twice for the same store from two checks).
    const seen = new Map<string, { id: string; name: string | null; eligible: boolean }>();
    for (const s of (raw as { id: string; name: string | null; eligible: boolean }[]) ?? []) {
      const had = seen.get(s.id);
      seen.set(s.id, { id: s.id, name: s.name ?? had?.name ?? null, eligible: !!s.eligible || !!had?.eligible });
    }
    return {
      id: r.advertiser_id, name: r.advertiser_name, currency: r.currency || "MYR", timezone: r.timezone || "Asia/Kuala_Lumpur",
      stores: [...seen.values()].map((s) => ({ ...s, spend7: spendOf(r.advertiser_id, s.id) })),
      spend7: spendOf(r.advertiser_id),
    };
  });

  return NextResponse.json(
    {
      bid,
      auths: conn ? [{ id: "tt", demo: conn.demo, connected: conn.connected, checked: conn.checked }] : [],
      accounts,
      // Server write mode for this brand, so a page can show "Mod ujian / Mod sebenar" before its first search.
      mode: adsWriteModeFor(bid),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

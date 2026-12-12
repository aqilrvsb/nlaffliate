import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import {
  encryptToken, exchangeAuthCode, listAdvertisers, listGmvMaxStores,
  tiktokConfigured, verifyState,
} from "@/lib/tiktokAds";
import { purgeBrandData, syncBrand } from "@/lib/tiktokSync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * TikTok OAuth redirect target — registered exactly as
 * https://www.nlaffliatearmy.com/api/tiktok-ads/callback
 *
 * Exchanges auth_code for a long-lived advertiser token (stored encrypted),
 * then lists every authorised advertiser and its GMV Max stores for the
 * Sambungan picker. Nothing is selected automatically unless there is exactly
 * one store, so the brand ticks only the ad accounts that are really theirs.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const back = (q: string) => NextResponse.redirect(new URL(`/brand?tab=sambungan&${q}`, url.origin));

  const code = url.searchParams.get("auth_code") || url.searchParams.get("code");
  const bid = await verifyState(url.searchParams.get("state"));
  if (!code || !bid) return back("err=state");

  const ctx = await getBrandContext();
  if (!ctx || ctx.brandUserId !== bid) return back("err=session");
  if (!tiktokConfigured()) return back("err=config");

  let token: string;
  let scope = "";
  let advIds: string[] = [];
  try {
    const t = await exchangeAuthCode(code);
    token = t.access_token;
    scope = t.scope;
    advIds = t.advertiser_ids;
  } catch {
    return back("err=token");
  }

  // A real connection replaces any DEMO data outright.
  await purgeBrandData(bid);
  await db.prepare("DELETE FROM tiktok_ads_links WHERE brand_user_id = ?").run(bid);
  await db
    .prepare(
      `INSERT INTO tiktok_ads_connections (brand_user_id, demo, access_token_enc, scope, connected_at)
       VALUES (?, false, ?, ?, now())
       ON CONFLICT (brand_user_id) DO UPDATE SET demo = false, access_token_enc = EXCLUDED.access_token_enc,
         scope = EXCLUDED.scope, connected_at = now(), last_sync_at = NULL, last_sync_ok = NULL,
         last_error = NULL, sync_lock_until = NULL, history_status = 'pending', history_cursor = NULL,
         history_from = ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 90),
         last_deep_sync_at = NULL, last_week_sync_at = NULL`
    )
    .run(bid, encryptToken(token), scope);

  let advertisers: { advertiser_id: string; advertiser_name: string }[] = [];
  try {
    advertisers = await listAdvertisers(token);
  } catch {
    advertisers = advIds.map((id) => ({ advertiser_id: id, advertiser_name: id }));
  }

  const pairs: { adv: string; advName: string; store: string; storeName: string | null; ok: boolean }[] = [];
  for (const a of advertisers.slice(0, 30)) {
    const stores = await listGmvMaxStores(token, a.advertiser_id).catch(() => []);
    if (stores.length === 0) {
      pairs.push({ adv: a.advertiser_id, advName: a.advertiser_name, store: "", storeName: null, ok: false });
    }
    for (const s of stores) {
      pairs.push({ adv: a.advertiser_id, advName: a.advertiser_name, store: s.store_id, storeName: s.store_name, ok: s.is_gmv_max_available });
    }
  }
  const usable = pairs.filter((p) => p.store && p.ok);
  for (const p of pairs) {
    await db
      .prepare(
        `INSERT INTO tiktok_ads_links (brand_user_id, advertiser_id, advertiser_name, store_id, store_name, gmv_max_available, selected)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (brand_user_id, advertiser_id, store_id) DO NOTHING`
      )
      .run(bid, p.adv, p.advName, p.store, p.storeName, p.ok, usable.length === 1 && p === usable[0]);
  }

  if (usable.length === 1) await syncBrand(bid).catch(() => null);
  return back("connected=1");
}

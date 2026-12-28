import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { encryptToken, exchangeAuthCode, tiktokConfigured, verifyState } from "@/lib/tiktokAds";
import { purgeBrandData, relinkAdAccounts, restartHistory, syncBrand } from "@/lib/tiktokSync";
import { auditWho, logAppEvent } from "@/lib/adsAudit";
import { autoEnableControls, hasShopConnected } from "@/lib/adsWrite";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * TikTok OAuth redirect target — registered exactly as
 * https://www.nlaffliatearmy.com/api/tiktok-ads/callback
 *
 * Exchanges auth_code for a long-lived advertiser token (stored encrypted),
 * then lists every authorised advertiser and its GMV Max stores; ad accounts
 * are linked automatically by the Seller Center shop id.
 *
 * Reconnect ("Sambung semula", e.g. after new TikTok permissions): a brand that
 * already has a REAL connection keeps everything — only the token + scope are
 * replaced in place, then the ad-account links are re-checked (pairs no longer
 * authorised are dropped, new ones back-filled). Only a first connection (or a
 * DEMO one) starts from scratch.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const back = (q: string) => NextResponse.redirect(new URL(`/brand?tab=sambungan&${q}`, url.origin));
  // Ad accounts in the shop's Business Center left unticked on TikTok's consent page → said at once
  // on Sambungan (count + up to 8 names), so the brand can reconnect and tick them.
  const untickedQ = (r: { unticked?: { id: string; name: string | null }[] } | null) =>
    r?.unticked?.length
      ? `&unticked=${r.unticked.length}&ut=${encodeURIComponent(r.unticked.slice(0, 8).map((a) => (a.name || a.id).replace(/\|/g, "/")).join("|"))}`
      : "";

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

  const prev = await db
    .prepare(
      `SELECT demo, to_char((disconnected_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1, 'YYYY-MM-DD') AS gap_from
         FROM tiktok_ads_connections WHERE brand_user_id = ?`
    )
    .get<{ demo: boolean; gap_from: string | null }>(bid);
  if (prev && !prev.demo) {
    // Same ad accounts? A different TikTok for Business login with no access to the linked accounts
    // would leave a token that reads nothing — keep the old one and say so.
    const linked = (await db
      .prepare("SELECT DISTINCT advertiser_id FROM tiktok_ads_links WHERE brand_user_id = ? AND (selected OR ttam_linked)")
      .all<{ advertiser_id: string }>(bid)).map((r) => String(r.advertiser_id));
    const granted = new Set(advIds.map(String));
    if (linked.length && granted.size && !linked.some((a) => granted.has(a)))
      return back(prev.gap_from ? "err=other_account_paused" : "err=other_account");
    await db
      .prepare(
        `UPDATE tiktok_ads_connections SET access_token_enc = ?, scope = ?, connected_at = now(), last_error = NULL,
                disconnected_at = NULL, sync_lock_until = NULL
          WHERE brand_user_id = ?`
      )
      .run(encryptToken(token), scope, bid);
    // New permissions → the ads-control gate asks TikTok again on the next visit.
    await db.prepare("DELETE FROM ads_scope_checks WHERE brand_user_id = ?").run(bid);
    const rr = await relinkAdAccounts(bid, token, advIds).catch(() => null);
    // Switches nobody ever flipped go ON when the new token reaches that platform.
    await autoEnableControls(bid, await auditWho(ctx)).catch(() => null);
    // Back after a "Putuskan" that kept the data: re-pull from the day before it (the 90-day
    // history stays) — the daily + week passes and this short history walk close the gap.
    if (prev.gap_from) await restartHistory(bid, undefined, prev.gap_from).catch(() => null);
    await logAppEvent(bid, await auditWho(ctx), { platform: "all", action: "reconnect", object_type: "connection", object_name: "TikTok Ads",
      after: { ad_accounts: advIds.length, ...(prev.gap_from ? { resumed_from: prev.gap_from } : {}) } });
    return back(`reconnected=1${untickedQ(rr)}`);
  }

  // A FIRST connection needs Seller Center (Langkah 1) — same rule as the connect button.
  if (!(await hasShopConnected(bid))) return back("err=no_shop");

  // A real connection replaces any DEMO data outright.
  await purgeBrandData(bid);
  await db.prepare("DELETE FROM tiktok_ads_links WHERE brand_user_id = ?").run(bid);
  await db.prepare("DELETE FROM ads_scope_checks WHERE brand_user_id = ?").run(bid);
  await db
    .prepare(
      `INSERT INTO tiktok_ads_connections (brand_user_id, demo, access_token_enc, scope, connected_at)
       VALUES (?, false, ?, ?, now())
       ON CONFLICT (brand_user_id) DO UPDATE SET demo = false, access_token_enc = EXCLUDED.access_token_enc,
         scope = EXCLUDED.scope, connected_at = now(), last_sync_at = NULL, last_sync_ok = NULL,
         last_error = NULL, sync_lock_until = NULL, history_status = 'pending', history_cursor = NULL,
         history_from = ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 90),
         last_deep_sync_at = NULL, last_week_sync_at = NULL,
         accounts_checked_at = NULL, accounts_info = NULL, accounts_error = NULL`
    )
    .run(bid, encryptToken(token), scope);

  // Lists ad accounts + GMV Max stores and records TikTok's real answer
  // (count + request_id, or the error) so Sambungan never hides an API error.
  // …and links every ad account whose GMV Max store is the brand's Seller Center shop.
  // WP-02: a fresh token closes the brand's open lost-access incidents for GMV Max.
  await import("@/lib/accessAlerts").then((m) => m.accessRestored(bid, "gmvmax", ["token", "scope", "account"])).catch(() => null);
  const r = await relinkAdAccounts(bid, token, advIds).catch(() => null);
  // New brand: both ads-control switches go ON when TikTok confirms the token reaches them.
  await autoEnableControls(bid, await auditWho(ctx)).catch(() => null);
  await logAppEvent(bid, await auditWho(ctx), { platform: "all", action: "connect", object_type: "connection", object_name: "TikTok Ads",
    after: { ad_accounts: advIds.length } });
  if (r && r.linked > 0) await syncBrand(bid).catch(() => null);
  return back(`connected=1${untickedQ(r)}`);
}

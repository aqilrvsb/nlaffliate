import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { ShopError, exchangeShopCode, listAuthorizedShops, shopConfigured, verifyShopState } from "@/lib/tiktokShop";
import { syncShop } from "@/lib/tiktokShopSync";
import { relinkAfterShop } from "@/lib/tiktokSync";
import { CLAIM_COOKIE, CLAIM_TTL_MIN, attachShop, createClaim, reauthShop, sealToken, type ClaimShop } from "@/lib/shopConnect";
import { auditWho, logAppEvent } from "@/lib/adsAudit";
import { esc, page, saveCreator, verifyCreatorState } from "@/lib/creatorLive";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Seller Center authorisation redirect — register exactly
 * https://www.nlaffliatearmy.com/api/tiktok-shop/callback
 *
 * Two ways in:
 *  1. From Sambungan ("Sambung TikTok Shop"): carries our signed state with the
 *     brand id → the shop is attached to that (logged-in) brand straight away.
 *  2. From the TikTok Shop App & Service Store (seller installs on TikTok's
 *     side): no / unknown state. The short-lived code is exchanged at once and
 *     parked as a 30-minute, single-use claim bound to this browser
 *     (httpOnly cookie); /tiktok-shop/claim then asks a logged-in brand to
 *     confirm which brand it belongs to.
 *
 * Either way: tokens are stored encrypted; the shop shown is the only one, or
 * the Malaysian one when there are several (changeable in Sambungan).
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const back = (q: string) => NextResponse.redirect(new URL(`/brand?tab=sambungan&${q}`, url.origin));
  const toClaim = (q: string) => NextResponse.redirect(new URL(`/tiktok-shop/claim?${q}`, url.origin));

  const code = url.searchParams.get("code") || url.searchParams.get("auth_code");
  const bid = await verifyShopState(url.searchParams.get("state"));

  // ── 3) A TikTok account holder agreed through an invite link (current LIVE viewers, lib/creatorLive.ts). ──
  const crBid = bid ? null : await verifyCreatorState(url.searchParams.get("state"));
  if (crBid) {
    if (!code || code === "null" || url.searchParams.get("error"))
      return page("Belum disambung", '<div class="c">Kebenaran tidak diberi. Buka link itu semula kalau mahu cuba lagi.</div>');
    try {
      const r = await saveCreator(crBid, code);
      if (r.problem === "scope")
        return page("Belum lengkap", '<div class="c">Kebenaran <b>Live Data</b> dimatikan. Buka link itu semula dan hidupkan Live Data sebelum tekan setuju.</div>');
      if (r.problem === "type")
        return page("Akaun tidak sesuai", '<div class="c">TikTok tidak mengenali akaun ini sebagai creator TikTok Shop. Log masuk dengan akaun yang buat LIVE.</div>');
      return page("Siap disambung", `<div class="c">Akaun <b>${esc(r.name || "TikTok")}</b> sudah disambung. Halaman ini boleh ditutup.</div>`);
    } catch (e) {
      console.error("[creator-connect]", e instanceof ShopError ? e.code : "error");
      return page("Belum berjaya", `<div class="c">TikTok menolak sambungan ini${e instanceof ShopError ? ` (kod ${e.code})` : ""}. Buka link itu semula untuk cuba lagi.</div>`);
    }
  }

  if (url.searchParams.get("error")) return bid ? back("shop_err=denied") : toClaim("err=denied");
  if (!code || code === "null") return bid ? back("shop_err=state") : toClaim("err=missing");
  if (!shopConfigured()) return bid ? back("shop_err=config") : toClaim("err=config");

  // ── 2) Store-initiated install: exchange now, park as a claim. ──
  if (!bid) {
    let t;
    try {
      t = await exchangeShopCode(code);
    } catch {
      return toClaim("err=token");
    }
    let shops: ClaimShop[] = [];
    try {
      shops = await listAuthorizedShops(t.access_token);
    } catch {
      return toClaim("err=shops");
    }
    if (!shops.length) return toClaim("err=noshop");
    const id = await createClaim(sealToken(t), shops);
    const res = toClaim(`c=${id}`);
    res.cookies.set(CLAIM_COOKIE, id, {
      httpOnly: true, secure: url.protocol === "https:", sameSite: "lax", path: "/", maxAge: CLAIM_TTL_MIN * 60,
    });
    return res;
  }

  // ── 1) Started from Sambungan (signed state) — unchanged behaviour. ──
  const ctx = await getBrandContext();
  if (!ctx || ctx.brandUserId !== bid) return back("shop_err=session");

  let t;
  try {
    t = await exchangeShopCode(code);
  } catch (e) {
    // TikTok's numeric code only (never the URL — it carries the secret), so a key/secret mismatch is diagnosable.
    return back(`shop_err=token${e instanceof ShopError && e.answered && Number.isFinite(e.code) ? `&shop_code=${e.code}` : ""}`);
  }
  let shops: ClaimShop[] = [];
  try {
    shops = await listAuthorizedShops(t.access_token);
  } catch {
    return back("shop_err=shops");
  }
  // Reconnecting the same shop ("Sambung semula"): new tokens + scopes, all data kept.
  const sealed = sealToken(t);
  if (await reauthShop(bid, sealed, shops)) {
    await logAppEvent(bid, await auditWho(ctx), { platform: "all", action: "reconnect", object_type: "connection", object_name: "TikTok Shop",
      after: { shops: shops.length } });
    // The ad accounts are matched by this shop's id: at once, not at the next ads sync.
    await relinkAfterShop(bid);
    return back("shop=reconnected");
  }
  // A first / different-shop connection replaces any DEMO (or older) shop data outright.
  const pick = await attachShop(bid, sealed, shops);
  if (pick)
    await logAppEvent(bid, await auditWho(ctx), { platform: "all", action: "connect", object_type: "connection", object_name: "TikTok Shop",
      after: { shop: pick.name ?? null, shops: shops.length } });
  // The ad accounts are matched by this shop's id: at once (GMV Max may have been connected first).
  if (pick) await relinkAfterShop(bid);
  if (pick) await syncShop(bid, 30_000).catch(() => null);
  return back(shops.length ? "shop=connected" : "shop_err=noshop");
}

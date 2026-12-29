/**
 * New TikTok permissions → "Sambung semula" notices on Sambungan.
 *
 * Ads (Business app): the ads-control scopes + Advanced rate tier were approved on
 * 17 Dec 2026 (MYT). A token issued before that cannot use them, so the GMV Max card
 * asks the brand to reconnect (in place — data and history are kept).
 *
 * Shop (Seller Center app): the 8 seller scopes the app requests. A token missing any of
 * them asks for a reconnect so Promosi & Pasaran can be switched on.
 * "creator.data.live.read.public" is NOT listed: it is a creator permission that TikTok has never
 * given to a seller login (0 of 13 shops, 29 Dec 2026), so asking for it made the notice permanent.
 */
export const SCOPES_APPROVED_AT = "2026-12-17T00:00:00+08:00";

export const SHOP_SCOPES = [
  "seller.authorization.info",
  "data.shop_analytics.public.read",
  "seller.promotion.info",
  "seller.promotion.write",
  "seller.growth.read",
  "seller.growth.write",
  "data.bestselling.public.read",
  "seller.shoppable.carousel",
] as const;

/** Shop scopes this token was not granted (stored space-separated, as at connect). */
export function missingShopScopes(granted: string | null | undefined): string[] {
  if (!granted || granted === "DEMO") return [];
  const have = new Set(granted.split(/[\s,]+/).filter(Boolean));
  return SHOP_SCOPES.filter((s) => !have.has(s));
}

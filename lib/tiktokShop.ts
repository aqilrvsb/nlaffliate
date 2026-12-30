import crypto from "node:crypto";
import { RATE_LIMIT_MESSAGE, RateLimited, isRateLimit, retryAfterSecs, ttLimited } from "@/lib/ttLimit";
import { SignJWT, jwtVerify } from "jose";

/**
 * TikTok Shop Partner API — Seller Center ANALYTICS for the Brand role (Phase 2).
 *
 * Marketing data only. We call: seller authorization (token get/refresh),
 * Get Authorized Shops, and four Analytics endpoints. No Order, Fulfillment,
 * Logistics, Finance or buyer endpoints are ever called, and nothing is
 * written to the shop.
 *
 * Scopes on the Partner Center app (the ONLY two):
 *   - seller.authorization.info        (Get Authorized Shops → shop_cipher)
 *   - data.shop_analytics.public.read  (TikTok Shop Analytics)
 *
 * Tokens (access ~7 days, refresh = authorisation length) are AES-256-GCM
 * encrypted at rest with the same key as the Marketing API token.
 *
 * Docs (verified): partner.tiktokshop.com/docv2 — authorization-overview-202407,
 * sign-your-api-request, get-authorized-shops-202309,
 * get-shop-performance-202609, get-shop-live-performance-list-202609,
 * get-shop-live-performance-overview-202609,
 * get-shop-product-performance-list-202611,
 * get-shop-video-performance-list-202605 (max 30-day window).
 */

export const SHOP_API = "https://open-api.tiktokglobalshop.com";
const SHOP_AUTH = "https://auth.tiktok-shops.com/api/v2/token";
const SHOP_AUTHORIZE = "https://services.tiktokshop.com/open/authorize"; // Rest of World (MY)

// The app key and service id are public identifiers (they appear in every
// request / the authorize link); only the secret is sensitive and lives in env.
// App = "NL Affiliate Army" (Partner Center, Marketing › Analytics & Reporting,
// MY local sellers). It replaced the rejected ERP app 6m7652mkb498o on 13 Dec 2026:
// tokens from that app cannot be refreshed or used with this key, so every
// connection remembers the app_key that issued it (see shopAppKey use in sync).
const appKey = () => process.env.TIKTOK_SHOP_APP_KEY || "6m6ie47qo24nh";
const serviceId = () => process.env.TIKTOK_SHOP_SERVICE_ID || "7718340317065529089";
const appSecret = () => process.env.TIKTOK_SHOP_APP_SECRET || "";

/** The app key new tokens are issued for (public identifier). */
export const shopAppKey = () => appKey();

export function shopConfigured(): boolean {
  return !!(appKey() && serviceId() && appSecret());
}

/* ── OAuth state (signed, 15 min, shop-purpose) ─────────────────── */

const stateKey = () =>
  new TextEncoder().encode(`tts-state:${process.env.JWT_SECRET || "dev-secret-change-me-please-32chars-min"}`);

export async function signShopState(brandUserId: number): Promise<string> {
  return new SignJWT({ bid: brandUserId, p: "shop", n: crypto.randomBytes(8).toString("hex") })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("15m")
    .sign(stateKey());
}

export async function verifyShopState(state: string | null): Promise<number | null> {
  if (!state) return null;
  try {
    const { payload } = await jwtVerify(state, stateKey());
    if (payload.p !== "shop") return null;
    const bid = Number(payload.bid);
    return Number.isFinite(bid) ? bid : null;
  } catch {
    return null;
  }
}

export function shopAuthUrl(state: string): string {
  const q = new URLSearchParams({ service_id: serviceId(), state });
  return `${SHOP_AUTHORIZE}?${q.toString()}`;
}

/* ── Errors ─────────────────────────────────────────────────────── */

export class ShopError extends Error {
  code: number;
  /** true = TikTok answered with an error code; false = no usable answer (network / HTTP). */
  answered: boolean;
  constructor(message: string, code: number, answered = true) {
    super(message);
    this.code = code;
    this.answered = answered;
  }
}

/* ── Tokens ─────────────────────────────────────────────────────── */

export type ShopToken = {
  access_token: string; access_expires_at: Date; refresh_token: string; refresh_expires_at: Date;
  open_id: string; seller_name: string; seller_region: string; granted_scopes: string[];
  /** 0 = seller, 1 = creator. */
  user_type?: number;
};

async function tokenCall(kind: "get" | "refresh", params: Record<string, string>): Promise<ShopToken> {
  const q = new URLSearchParams({ app_key: appKey(), app_secret: appSecret(), ...params });
  const res = await fetch(`${SHOP_AUTH}/${kind}?${q.toString()}`, {
    signal: AbortSignal.timeout(20_000),
    cache: "no-store",
  });
  const json: any = await res.json().catch(() => null);
  // Never echo the URL (it carries the secret) — only TikTok's message.
  if (!json) throw new ShopError(`TikTok Shop HTTP ${res.status}`, res.status, false);
  if (json.code !== 0 || !json.data?.access_token)
    throw new ShopError(String(json.message || "TikTok Shop token error"), Number(json.code) || -1);
  const d = json.data;
  const at = (n: unknown) => new Date(Number(n) * 1000);
  return {
    access_token: String(d.access_token),
    access_expires_at: at(d.access_token_expire_in),
    refresh_token: String(d.refresh_token),
    refresh_expires_at: at(d.refresh_token_expire_in),
    open_id: String(d.open_id ?? ""),
    seller_name: String(d.seller_name ?? ""),
    seller_region: String(d.seller_base_region ?? ""),
    granted_scopes: Array.isArray(d.granted_scopes) ? d.granted_scopes.map(String) : [],
    user_type: Number(d.user_type ?? 0),
  };
}

/** auth_code → tokens. grant_type is literally "authorized_code" (TikTok Shop spec). */
export const exchangeShopCode = (authCode: string) =>
  tokenCall("get", { auth_code: authCode, grant_type: "authorized_code" });

export const refreshShopToken = (refreshToken: string) =>
  tokenCall("refresh", { refresh_token: refreshToken, grant_type: "refresh_token" });

/* ── Signed API client ──────────────────────────────────────────── */

/**
 * HMAC-SHA256 signature: secret + path + (sorted key+value, excluding sign &
 * access_token) + body + secret, keyed with the app secret, hex-encoded.
 */
export function signShopRequest(path: string, query: Record<string, string>, body: string, secret: string): string {
  const keys = Object.keys(query).filter((k) => k !== "sign" && k !== "access_token").sort();
  const input = secret + path + keys.map((k) => k + query[k]).join("") + body + secret;
  return crypto.createHmac("sha256", secret).update(input).digest("hex");
}

/** Webhook check: Authorization = hex HMAC-SHA256(app_secret, app_key + raw body), constant-time compare. */
export function verifyShopWebhook(rawBody: string, authorization: string | null): boolean {
  const secret = appSecret();
  if (!secret || !authorization) return false;
  const expected = Buffer.from(crypto.createHmac("sha256", secret).update(appKey() + rawBody, "utf8").digest("hex"), "utf8");
  const got = Buffer.from(authorization.trim().toLowerCase(), "utf8");
  return expected.length === got.length && crypto.timingSafeEqual(expected, got);
}

/** TikTok's codes for a shop / seller that is no longer active (doc p9x5je85: stop calling for it). */
export const INACTIVE_CODES = new Set([36009043, 36009044]);
export const INACTIVE_SHOP_MESSAGE =
  "Kedai ini tidak aktif di TikTok Shop (dinyahaktif, ditolak atau sedang ditutup). Data kedai tidak dapat dikemas kini sehingga kedai aktif semula.";

export async function shopFetch(
  path: string,
  opts: { token: string; cipher?: string; query?: Record<string, unknown>; timeoutMs?: number; body?: unknown }
): Promise<any> {
  // body: a POST (JSON); the signature covers the exact body string sent.
  const bodyStr = opts.body === undefined ? "" : JSON.stringify(opts.body);
  const query: Record<string, string> = { app_key: appKey(), timestamp: String(Math.floor(Date.now() / 1000)) };
  if (opts.cipher) query.shop_cipher = opts.cipher;
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v === undefined || v === null || v === "") continue;
    query[k] = Array.isArray(v) ? v.join(",") : String(v);
  }
  // Rate limits per shop (+ app-wide pacing): see lib/ttLimit.ts. The URL is signed with a
  // timestamp, so a retry re-signs.
  try {
    return await ttLimited("shop", opts.cipher || null, async () => {
      query.timestamp = String(Math.floor(Date.now() / 1000));
      query.sign = signShopRequest(path, query, bodyStr, appSecret());
      const res = await fetch(`${SHOP_API}${path}?${new URLSearchParams(query).toString()}`, {
        method: opts.body === undefined ? "GET" : "POST",
        body: opts.body === undefined ? undefined : bodyStr,
        headers: { "x-tts-access-token": opts.token, "content-type": "application/json" },
        signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
        cache: "no-store",
      });
      const json: any = await res.json().catch(() => null);
      if (isRateLimit(res.status, json?.code, json?.message))
        return { limited: true as const, retryAfter: retryAfterSecs(res.headers.get("retry-after")),
          info: { status: res.status, code: json?.code == null ? null : Number(json.code), message: String(json?.message ?? ""), requestId: json?.request_id ? String(json.request_id) : null } };
      if (!json) throw new ShopError(`TikTok Shop HTTP ${res.status}`, res.status, false);
      // Since 20 Jul 2026: a DEACTIVATED / REJECTED / WITHDRAW / CLOSING shop (36009043) or seller (36009044)
      // answers 401 — said plainly, so Kesihatan Sync and the brand see why the shop stopped updating.
      if (INACTIVE_CODES.has(Number(json.code))) throw new ShopError(INACTIVE_SHOP_MESSAGE, Number(json.code));
      if (json.code !== 0) throw new ShopError(String(json.message || "TikTok Shop error"), Number(json.code));
      return { limited: false as const, value: json.data ?? {} };
    }, path);
  } catch (e) {
    // "answered = false": a rate limit is never a reason to ask the seller to reconnect.
    if (e instanceof RateLimited) throw new ShopError(RATE_LIMIT_MESSAGE, 429, false);
    throw e;
  }
}

/* ── Endpoints ──────────────────────────────────────────────────── */

export type AuthorizedShop = { id: string; name: string; region: string; seller_type: string; cipher: string; code: string };

export async function listAuthorizedShops(token: string): Promise<AuthorizedShop[]> {
  const d = await shopFetch("/authorization/202309/shops", { token });
  return (Array.isArray(d.shops) ? d.shops : []).map((s: any) => ({
    id: String(s.id), name: String(s.name ?? ""), region: String(s.region ?? ""),
    seller_type: String(s.seller_type ?? ""), cipher: String(s.cipher ?? ""), code: String(s.code ?? ""),
  }));
}

/** Money objects come back as {amount: "12.34", currency}. */
export const amt = (m: any): number => {
  const n = Number(m?.amount ?? m ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};
export const int = (v: any): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n) : 0;
};

/** Shop performance per day (granularity 1D). end is exclusive. */
export async function getShopPerformance(token: string, cipher: string, start: string, endExcl: string) {
  const d = await shopFetch("/analytics/202609/shop/performance", {
    token, cipher, query: { start_date_ge: start, end_date_lt: endExcl, granularity: "1D", currency: "LOCAL" },
  });
  return { latest: (d.latest_available_date as string) || null, intervals: (d.performance?.intervals ?? []) as any[] };
}

export type LiveAccountType = "OFFICIAL_ACCOUNTS" | "MARKETING_ACCOUNTS" | "AFFILIATE_ACCOUNTS";

/** LIVE sessions of one account type, all pages up to maxPages × 100. */
export async function getShopLives(
  token: string, cipher: string, start: string, endExcl: string, accountType: LiveAccountType, maxPages = 5
) {
  const out: any[] = [];
  let pageToken = "";
  let latest: string | null = null;
  for (let p = 0; p < maxPages; p++) {
    const d = await shopFetch("/analytics/202609/shop_lives/performance", {
      token, cipher,
      query: {
        start_date_ge: start, end_date_lt: endExcl, account_type: accountType, page_size: 100,
        sort_field: "live_attributed_gmv", sort_order: "DESC", currency: "LOCAL", page_token: pageToken || undefined,
      },
    });
    latest = d.latest_available_date || latest;
    out.push(...(d.live_stream_sessions ?? []));
    pageToken = d.next_page_token || "";
    if (!pageToken) break;
  }
  return { latest, sessions: out };
}

/**
 * Real-time LIVE totals for today (shop local time). start_date_ge/end_date_lt
 * are required even with today=true (TikTok then overrides them with today), so
 * the caller passes today and tomorrow in MYT.
 */
export async function getShopLiveToday(token: string, cipher: string, today: string, tomorrow: string) {
  const d = await shopFetch("/analytics/202609/shop_lives/overview_performance", {
    token, cipher,
    query: {
      start_date_ge: today, end_date_lt: tomorrow, today: "true",
      granularity: "ALL", currency: "LOCAL", account_type: "ALL",
    },
  });
  const i = (d.performance?.intervals ?? [])[0] ?? {};
  return {
    gmv: amt(i.live_attributed_gmv), sku_orders: int(i.live_attributed_sku_orders),
    // 202609 returns no views total for today (only GMV/orders/items/CTR): null, never a fake 0.
    items_sold: int(i.live_attributed_items_sold), views: i.views == null ? null : int(i.views),
    updated_at: (d.updated_at as string) || null,
  };
}

/**
 * Whole-shop GMV / items sold / customers / visitors per hour for one day
 * (shop local time, within 30 days, INCLUDING today — real time).
 */
export async function getShopHourly(token: string, cipher: string, date: string) {
  const d = await shopFetch(`/analytics/202510/shop/performance/${date}/performance_per_hour`, {
    token, cipher, query: { currency: "LOCAL" },
  });
  const p = d.performance ?? {};
  return {
    readyTs: Number(p.latest_available_timestamp) || null,
    overall: (p.overall ?? null) as any,
    intervals: (p.intervals ?? []) as any[],
  };
}

/**
 * One finished LIVE broken down per minute (official / marketing accounts only;
 * available after the LIVE ends). All pages up to maxPages.
 */
export async function getLiveMinutes(token: string, cipher: string, liveId: string, maxPages = 10) {
  const out: any[] = [];
  let overall: any = null;
  let pageToken = "";
  for (let p = 0; p < maxPages; p++) {
    const d = await shopFetch(`/analytics/202510/shop_lives/${encodeURIComponent(liveId)}/performance_per_minutes`, {
      token, cipher, query: { currency: "LOCAL", page_token: pageToken || undefined },
    });
    overall = d.performance?.overall ?? overall;
    out.push(...(d.performance?.intervals ?? []));
    pageToken = d.next_page_token || "";
    if (!pageToken) break;
  }
  return { overall, intervals: out };
}

/** Product performance for one window (traffic_source ALL), top N by GMV. */
export async function getShopProducts(token: string, cipher: string, start: string, endExcl: string, maxPages = 2) {
  const out: any[] = [];
  let pageToken = "";
  for (let p = 0; p < maxPages; p++) {
    const d = await shopFetch("/analytics/202611/shop_products/performance", {
      token, cipher,
      query: {
        start_date_ge: start, end_date_lt: endExcl, traffic_source: "ALL", page_size: 100,
        sort_field: "GMV", sort_order: "DESC", currency: "LOCAL", page_token: pageToken || undefined,
      },
    });
    out.push(...(d.products ?? []));
    pageToken = d.next_page_token || "";
    if (!pageToken) break;
  }
  return out;
}

/** Video performance for one window (≤ 30 days), all account types, top N by GMV. */
export async function getShopVideos(token: string, cipher: string, start: string, endExcl: string, maxPages = 2) {
  const out: any[] = [];
  let pageToken = "";
  for (let p = 0; p < maxPages; p++) {
    const d = await shopFetch("/analytics/202605/shop_videos/performance", {
      token, cipher,
      query: {
        start_date_ge: start, end_date_lt: endExcl, account_type: "ALL", page_size: 100,
        sort_field: "gmv", sort_order: "DESC", currency: "LOCAL", page_token: pageToken || undefined,
      },
    });
    out.push(...(d.videos ?? []));
    pageToken = d.next_page_token || "";
    if (!pageToken) break;
  }
  return out;
}

import crypto from "node:crypto";
import { SignJWT, jwtVerify } from "jose";

/**
 * TikTok Marketing API (v1.3) — GMV Max LIVE reporting for the Brand role.
 *
 * READ-ONLY by design: we only call OAuth, advertiser info, GMV Max store list
 * and GMV Max reports. Nothing here creates, edits or pauses ads.
 *
 * Security (as promised to TikTok):
 *  - the access token is AES-256-GCM encrypted at rest (key from env),
 *  - app secret / tokens are never logged or sent to the browser,
 *  - no end-user personal data is requested or stored,
 *  - disconnect deletes every synced row for that brand.
 *
 * Without TIKTOK_ADS_APP_ID / TIKTOK_ADS_SECRET the whole feature runs in a
 * clearly-labelled DEMO MODE with seeded rows (see seedDemo).
 */

export const TT_BASE = "https://business-api.tiktok.com/open_api/v1.3";
const TT_AUTH = "https://business-api.tiktok.com/portal/auth";
export const CALLBACK_URL =
  process.env.TIKTOK_ADS_REDIRECT_URI || "https://www.nlaffliatearmy.com/api/tiktok-ads/callback";

export function tiktokConfigured(): boolean {
  return !!(process.env.TIKTOK_ADS_APP_ID && process.env.TIKTOK_ADS_SECRET);
}

/* ── Token encryption (AES-256-GCM) ─────────────────────────────── */

function tokenKey(): Buffer {
  // Dedicated key preferred; JWT_SECRET is an env-only fallback so the key is
  // never stored next to the ciphertext in the database.
  const raw = process.env.TIKTOK_TOKEN_KEY || process.env.JWT_SECRET;
  if (!raw) throw new Error("TIKTOK_TOKEN_KEY belum ditetapkan.");
  return crypto.createHash("sha256").update(`tiktok-ads-token:${raw}`).digest();
}

export function encryptToken(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", tokenKey(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), ct.toString("base64")].join(":");
}

export function decryptToken(enc: string): string {
  const [v, iv, tag, ct] = String(enc).split(":");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("Token rosak.");
  const d = crypto.createDecipheriv("aes-256-gcm", tokenKey(), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8");
}

/* ── OAuth state (signed, 15 min) ───────────────────────────────── */

const stateKey = () =>
  new TextEncoder().encode(
    `tt-state:${process.env.JWT_SECRET || "dev-secret-change-me-please-32chars-min"}`
  );

export async function signState(brandUserId: number): Promise<string> {
  return new SignJWT({ bid: brandUserId, n: crypto.randomBytes(8).toString("hex") })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("15m")
    .sign(stateKey());
}

export async function verifyState(state: string | null): Promise<number | null> {
  if (!state) return null;
  try {
    const { payload } = await jwtVerify(state, stateKey());
    const bid = Number(payload.bid);
    return Number.isFinite(bid) ? bid : null;
  } catch {
    return null;
  }
}

export function authUrl(state: string): string {
  const q = new URLSearchParams({
    app_id: process.env.TIKTOK_ADS_APP_ID || "",
    state,
    redirect_uri: CALLBACK_URL,
  });
  return `${TT_AUTH}?${q.toString()}`;
}

/* ── HTTP client ────────────────────────────────────────────────── */

export class TikTokError extends Error {
  code: number;
  requestId: string | null;
  constructor(message: string, code: number, requestId: string | null = null) {
    super(message);
    this.code = code;
    this.requestId = requestId;
  }
}

type TtOpts = { token?: string; method?: "GET" | "POST"; query?: Record<string, unknown>; body?: unknown; timeoutMs?: number };

export async function ttFetch(path: string, opts: TtOpts = {}): Promise<any> {
  return (await ttFetchMeta(path, opts)).data;
}

/** ttFetch plus TikTok's request_id (for diagnostics shown in Sambungan). */
export async function ttFetchMeta(path: string, opts: TtOpts = {}): Promise<{ data: any; requestId: string | null }> {
  const url = new URL(TT_BASE + path);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v === undefined || v === null) continue;
    // TikTok GET endpoints take arrays/objects as JSON-encoded strings.
    url.searchParams.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  }
  const headers: Record<string, string> = {};
  if (opts.token) headers["Access-Token"] = opts.token;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(url, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    cache: "no-store",
  });
  const json: any = await res.json().catch(() => null);
  if (!json) throw new TikTokError(`TikTok HTTP ${res.status}`, res.status);
  const requestId = json.request_id ? String(json.request_id) : null;
  if (json.code !== 0) throw new TikTokError(String(json.message || "TikTok error"), Number(json.code), requestId);
  return { data: json.data ?? {}, requestId };
}

export async function exchangeAuthCode(authCode: string): Promise<{
  access_token: string; advertiser_ids: string[]; scope: string;
}> {
  const d = await ttFetch("/oauth2/access_token/", {
    method: "POST",
    body: {
      app_id: process.env.TIKTOK_ADS_APP_ID,
      secret: process.env.TIKTOK_ADS_SECRET,
      auth_code: authCode,
    },
  });
  if (!d.access_token) throw new Error("TikTok tidak memulangkan access token.");
  return {
    access_token: String(d.access_token),
    advertiser_ids: Array.isArray(d.advertiser_ids) ? d.advertiser_ids.map(String) : [],
    scope: Array.isArray(d.scope) ? d.scope.join(",") : String(d.scope ?? ""),
  };
}

export async function listAdvertisers(token: string): Promise<{
  list: { advertiser_id: string; advertiser_name: string }[]; requestId: string | null;
}> {
  const { data: d, requestId } = await ttFetchMeta("/oauth2/advertiser/get/", {
    token,
    query: { app_id: process.env.TIKTOK_ADS_APP_ID, secret: process.env.TIKTOK_ADS_SECRET },
  });
  return {
    list: (d.list ?? []).map((a: any) => ({
      advertiser_id: String(a.advertiser_id),
      advertiser_name: String(a.advertiser_name ?? a.advertiser_id),
    })),
    requestId,
  };
}

export async function listGmvMaxStores(token: string, advertiserId: string): Promise<{
  store_id: string; store_name: string; is_gmv_max_available: boolean;
}[]> {
  const d = await ttFetch("/gmv_max/store/list/", { token, query: { advertiser_id: advertiserId } });
  return (d.store_list ?? []).map((s: any) => ({
    store_id: String(s.store_id),
    store_name: String(s.store_name ?? s.store_id),
    is_gmv_max_available: s.is_gmv_max_available !== false,
  }));
}

export async function revokeToken(token: string): Promise<void> {
  await ttFetch("/oauth2/revoke_token/", {
    method: "POST",
    timeoutMs: 8_000,
    body: {
      app_id: process.env.TIKTOK_ADS_APP_ID,
      secret: process.env.TIKTOK_ADS_SECRET,
      access_token: token,
    },
  });
}

/** Every page of a GMV Max report (capped, so a runaway never hangs a sync). */
export async function reportAll(token: string, query: Record<string, unknown>): Promise<any[]> {
  const out: any[] = [];
  for (let page = 1; page <= 20; page++) {
    const d = await ttFetch("/gmv_max/report/get/", { token, query: { ...query, page, page_size: 1000 } });
    out.push(...(d.list ?? []));
    const total = Number(d.page_info?.total_page ?? 1);
    if (page >= total) break;
  }
  return out;
}

/**
 * Every page of a BASIC synchronous report (/report/integrated/get/). Per the
 * docs this endpoint does NOT carry GMV Max campaigns (those come from
 * /gmv_max/report/get/), so it is the "TTAM" (non-GMV-Max) side.
 */
export async function integratedAll(token: string, query: Record<string, unknown>): Promise<any[]> {
  const out: any[] = [];
  for (let page = 1; page <= 20; page++) {
    const d = await ttFetch("/report/integrated/get/", { token, query: { ...query, page, page_size: 1000 } });
    out.push(...(d.list ?? []));
    const total = Number(d.page_info?.total_page ?? 1);
    if (page >= total) break;
  }
  return out;
}

/* ── Time helpers (ad-account time is assumed Malaysia, UTC+8) ──── */

const MYT_MS = 8 * 3600 * 1000;
const pad = (n: number) => String(n).padStart(2, "0");

/** A Date shifted so its UTC fields read as Malaysia wall-clock time. */
export function nowMYT(): Date {
  return new Date(Date.now() + MYT_MS);
}
export function ymd(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
export function ts(d: Date): string {
  return `${ymd(d)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
/** "2026-12-12 14:03:00" (wall-clock) -> Date whose UTC fields are that time. */
export function parseWall(s: string | null | undefined): Date | null {
  const m = String(s ?? "").match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)));
}
/** YYYY-MM-DD plus n days. */
export function addDays(date: string, n: number): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
/** Inclusive [from, to] split into windows of at most `size` days, newest first. */
export function windows(from: string, to: string, size: number): [string, string][] {
  const out: [string, string][] = [];
  let end = to;
  while (end >= from) {
    const start = addDays(end, -(size - 1)) < from ? from : addDays(end, -(size - 1));
    out.push([start, end]);
    end = addDays(start, -1);
  }
  return out;
}
export const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

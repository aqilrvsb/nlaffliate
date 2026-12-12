import crypto from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import db from "@/lib/db";
import { durationToSeconds } from "@/lib/format";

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
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

async function ttFetch(
  path: string,
  opts: { token?: string; method?: "GET" | "POST"; query?: Record<string, unknown>; body?: unknown; timeoutMs?: number } = {}
): Promise<any> {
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
  if (json.code !== 0) throw new TikTokError(String(json.message || "TikTok error"), Number(json.code));
  return json.data ?? {};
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

export async function listAdvertisers(token: string): Promise<{ advertiser_id: string; advertiser_name: string }[]> {
  const d = await ttFetch("/oauth2/advertiser/get/", {
    token,
    query: { app_id: process.env.TIKTOK_ADS_APP_ID, secret: process.env.TIKTOK_ADS_SECRET },
  });
  return (d.list ?? []).map((a: any) => ({
    advertiser_id: String(a.advertiser_id),
    advertiser_name: String(a.advertiser_name ?? a.advertiser_id),
  }));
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
async function reportAll(token: string, query: Record<string, unknown>): Promise<any[]> {
  const out: any[] = [];
  for (let page = 1; page <= 20; page++) {
    const d = await ttFetch("/gmv_max/report/get/", { token, query: { ...query, page, page_size: 1000 } });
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
function ts(d: Date): string {
  return `${ymd(d)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
/** "2026-12-12 14:03:00" (wall-clock) -> Date whose UTC fields are that time. */
function parseWall(s: string | null | undefined): Date | null {
  const m = String(s ?? "").match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)));
}

/* ── Persisting rooms ───────────────────────────────────────────── */

export type RoomRow = {
  advertiser_id: string;
  advertiser_name: string | null;
  store_id: string | null;
  campaign_id: string;
  campaign_name: string | null;
  room_id: string;
  tt_account_name: string | null;
  live_name: string | null;
  live_status: string | null;
  launched_at: string | null;
  ended_at: string | null;
  duration: string | null;
  live_views: number;
  cost: number;
  gross_revenue: number;
  roi: number;
  orders: number;
};

/** One statement for the whole batch (jsonb_to_recordset), upserting per room. */
async function upsertRooms(brandUserId: number, rows: RoomRow[], demo: boolean) {
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    await db
      .prepare(
        `INSERT INTO tiktok_live_rooms
           (brand_user_id, advertiser_id, advertiser_name, store_id, campaign_id, campaign_name,
            room_id, tt_account_name, live_name, live_status, launched_at, ended_at, duration,
            live_views, cost, gross_revenue, roi, orders, demo, synced_at)
         SELECT ?, x.advertiser_id, x.advertiser_name, x.store_id, x.campaign_id, x.campaign_name,
                x.room_id, x.tt_account_name, x.live_name, x.live_status,
                x.launched_at::timestamp, x.ended_at::timestamp, x.duration,
                x.live_views, x.cost, x.gross_revenue, x.roi, x.orders, ?, now()
           FROM jsonb_to_recordset((?::text)::jsonb) AS x(
             advertiser_id text, advertiser_name text, store_id text, campaign_id text,
             campaign_name text, room_id text, tt_account_name text, live_name text,
             live_status text, launched_at text, ended_at text, duration text,
             live_views numeric, cost numeric, gross_revenue numeric, roi numeric, orders int)
         ON CONFLICT (brand_user_id, advertiser_id, campaign_id, room_id) DO UPDATE SET
           advertiser_name = EXCLUDED.advertiser_name, store_id = EXCLUDED.store_id,
           campaign_name = EXCLUDED.campaign_name, tt_account_name = EXCLUDED.tt_account_name,
           live_name = EXCLUDED.live_name, live_status = EXCLUDED.live_status,
           launched_at = EXCLUDED.launched_at, ended_at = EXCLUDED.ended_at,
           duration = EXCLUDED.duration, live_views = EXCLUDED.live_views, cost = EXCLUDED.cost,
           gross_revenue = EXCLUDED.gross_revenue, roi = EXCLUDED.roi, orders = EXCLUDED.orders,
           demo = EXCLUDED.demo, synced_at = now()`
      )
      .run(brandUserId, demo, JSON.stringify(chunk));
  }
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/* ── Real sync ──────────────────────────────────────────────────── */

/**
 * Two calls per (advertiser, store), straight from the GMV Max report docs:
 *  1. campaign level (dims campaign_id, LIVE only) — gives campaign_name and
 *     tt_account_name, which the room level does NOT expose;
 *  2. room level (dims campaign_id+room_id, campaign_ids filter required) —
 *     live_status ONGOING/END, launch time, duration, views, cost, GMV, ROI.
 * Range = yesterday..today so a LIVE that crosses midnight is still complete.
 */
async function syncReal(brandUserId: number, token: string): Promise<number> {
  const links = await db
    .prepare(
      `SELECT advertiser_id, advertiser_name, store_id FROM tiktok_ads_links
        WHERE brand_user_id = ? AND selected AND store_id <> ''`
    )
    .all<{ advertiser_id: string; advertiser_name: string | null; store_id: string }>(brandUserId);

  const today = nowMYT();
  const yest = new Date(today.getTime() - 86400_000);
  const range = { start_date: ymd(yest), end_date: ymd(today) };
  let total = 0;

  for (const l of links) {
    const base = { advertiser_id: l.advertiser_id, store_ids: [l.store_id], ...range };
    const camps = await reportAll(token, {
      ...base,
      dimensions: ["campaign_id"],
      metrics: ["campaign_name", "tt_account_name", "cost"],
      filtering: { gmv_max_promotion_types: ["LIVE"] },
    });
    const campInfo = new Map<string, { name: string | null; acc: string | null }>();
    for (const c of camps) {
      const id = String(c.dimensions?.campaign_id ?? "");
      if (!id) continue;
      campInfo.set(id, {
        name: c.metrics?.campaign_name ?? null,
        acc: c.metrics?.tt_account_name ?? null,
      });
    }

    const ids = [...campInfo.keys()];
    const rows: RoomRow[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const list = await reportAll(token, {
        ...base,
        dimensions: ["campaign_id", "room_id"],
        metrics: [
          "live_name", "live_status", "live_launched_time", "live_duration",
          "cost", "gross_revenue", "orders", "roi", "live_views",
        ],
        filtering: { gmv_max_promotion_types: ["LIVE"], campaign_ids: ids.slice(i, i + 100) },
      });
      for (const r of list) {
        const cid = String(r.dimensions?.campaign_id ?? "");
        const rid = String(r.dimensions?.room_id ?? "");
        if (!cid || !rid) continue;
        const m = r.metrics ?? {};
        const launched = parseWall(m.live_launched_time);
        const status = m.live_status ? String(m.live_status).toUpperCase() : null;
        const secs = durationToSeconds(m.live_duration);
        const ended = launched && status === "END" && secs > 0 ? new Date(launched.getTime() + secs * 1000) : null;
        rows.push({
          advertiser_id: l.advertiser_id,
          advertiser_name: l.advertiser_name,
          store_id: l.store_id,
          campaign_id: cid,
          campaign_name: campInfo.get(cid)?.name ?? null,
          room_id: rid,
          tt_account_name: campInfo.get(cid)?.acc ?? null,
          live_name: m.live_name ?? null,
          live_status: status,
          launched_at: launched ? ts(launched) : null,
          ended_at: ended ? ts(ended) : null,
          duration: m.live_duration ?? null,
          live_views: num(m.live_views),
          cost: num(m.cost),
          gross_revenue: num(m.gross_revenue),
          roi: num(m.roi),
          orders: Math.round(num(m.orders)),
        });
      }
    }
    await upsertRooms(brandUserId, rows, false);
    total += rows.length;
  }
  return total;
}

/**
 * Sync one brand. Guarded by a short DB lock so the cron and a manual
 * "Segerak sekarang" never run the same brand at once.
 */
export async function syncBrand(brandUserId: number): Promise<{ ok: boolean; rooms: number; error?: string; skipped?: boolean }> {
  const conn = await db
    .prepare(
      `UPDATE tiktok_ads_connections SET sync_lock_until = now() + interval '2 minutes'
        WHERE brand_user_id = ? AND (sync_lock_until IS NULL OR sync_lock_until < now())
        RETURNING demo, access_token_enc`
    )
    .get<{ demo: boolean; access_token_enc: string | null }>(brandUserId);
  if (!conn) return { ok: true, rooms: 0, skipped: true };

  let rooms = 0;
  let error: string | undefined;
  try {
    if (conn.demo) {
      rooms = await seedDemo(brandUserId);
    } else {
      if (!tiktokConfigured()) throw new Error("TIKTOK_ADS_APP_ID / TIKTOK_ADS_SECRET belum ditetapkan.");
      if (!conn.access_token_enc) throw new Error("Tiada token — sila sambung semula.");
      rooms = await syncReal(brandUserId, decryptToken(conn.access_token_enc));
    }
  } catch (e: any) {
    // Message only — never the request URL/headers, which carry the token.
    error = String(e?.message || e).slice(0, 300);
  }
  await db
    .prepare(
      `UPDATE tiktok_ads_connections
          SET last_sync_at = now(), last_sync_ok = ?, last_error = ?, sync_lock_until = NULL
        WHERE brand_user_id = ?`
    )
    .run(!error, error ?? null, brandUserId);
  return { ok: !error, rooms, error };
}

/** Delete everything synced for a brand (disconnect). */
export async function purgeBrandTikTok(brandUserId: number) {
  await db.prepare("DELETE FROM tiktok_live_rooms WHERE brand_user_id = ?").run(brandUserId);
  await db.prepare("DELETE FROM tiktok_ads_links WHERE brand_user_id = ?").run(brandUserId);
  await db.prepare("DELETE FROM tiktok_account_map WHERE brand_user_id = ?").run(brandUserId);
  await db.prepare("DELETE FROM tiktok_ads_connections WHERE brand_user_id = ?").run(brandUserId);
}

/* ── DEMO MODE ──────────────────────────────────────────────────── */

/** Deterministic PRNG so demo history is stable between re-seeds. */
function rng(seedStr: string) {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) { h ^= seedStr.charCodeAt(i); h = Math.imul(h, 16777619); }
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DEMO_SAMPLE_DAY = "2026-12-12";
/** The owner's real "REPORT TAMAT LIVE 5 PETANG (12/12)" figures. */
const OWNER_SAMPLE: { acc: string; start: string; dur: string; views: number; cost: number; gmv: number; roi: number; orders: number }[] = [
  { acc: "cikgu_alim",       start: "14:03:00", dur: "2h 58m 10s", views: 573, cost: 48.08,  gmv: 162, roi: 3.36, orders: 2 },
  { acc: "khairulwellness",  start: "15:01:00", dur: "1h 57m 20s", views: 509, cost: 0.2,    gmv: 0,   roi: 0,    orders: 0 },
  { acc: "hajarr495",        start: "14:00:00", dur: "3h 2m 5s",   views: 359, cost: 61.64,  gmv: 0,   roi: 0,    orders: 0 },
  { acc: "yayasoulmatee_",   start: "14:31:00", dur: "2h 29m 40s", views: 479, cost: 56.24,  gmv: 469, roi: 6.44, orders: 5 },
  { acc: "ummisoulmatee",    start: "14:05:00", dur: "2h 54m 30s", views: 635, cost: 77.38,  gmv: 343, roi: 5.07, orders: 4 },
  { acc: "sharingbyheza",    start: "14:00:00", dur: "3h 4m 15s",  views: 814, cost: 248.22, gmv: 785, roi: 3.73, orders: 9 },
];
/** History pool: the owner's accounts plus real KIYORA affiliates' handles. */
const DEMO_ACCOUNTS = [
  "cikgu_alim", "khairulwellness", "hajarr495", "yayasoulmatee_", "ummisoulmatee", "sharingbyheza",
  "lovelyn.shop1", "zacyani", "acuuushopp_", "unclepit.my", "smiledanger77", "mieza777",
];
const DEMO_SLOTS = [
  { start: 10, hours: 2 },
  { start: 14, hours: 3 },
  { start: 20, hours: 3 },
];

function fmtDur(secs: number): string {
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  return `${h}h ${m}m ${s}s`;
}

/**
 * (Re)build a brand's DEMO rows relative to now: 13 days of history, the
 * owner's 12/12 5pm sample, and three rooms ONGOING right now. Every row is
 * demo = true and the UI labels it as such.
 */
export async function seedDemo(brandUserId: number): Promise<number> {
  // Real brands must never receive fake numbers — only flagged demo logins.
  if (!(await demoAllowed(brandUserId))) throw new Error("Brand ini bukan akaun DEMO.");
  const cat = await db
    .prepare(
      `SELECT b.name FROM brand_user_brands ub JOIN brands b ON b.id = ub.brand_id
        WHERE ub.brand_user_id = ? ORDER BY b.name LIMIT 1`
    )
    .get<{ name: string }>(brandUserId);
  const brand = (cat?.name || "BRAND").toUpperCase();

  const ADV = [
    { id: "DEMO-7401000000001", name: `${brand} HQ — Akaun Iklan 1 (DEMO)` },
    { id: "DEMO-7401000000002", name: `${brand} HQ — Akaun Iklan 2 (DEMO)` },
  ];
  const STORE = { id: "DEMO-STORE-001", name: `${brand} Official Shop (DEMO)` };

  // Demo ad-account picker rows: both "authorised", both ticked.
  for (const a of ADV) {
    await db
      .prepare(
        `INSERT INTO tiktok_ads_links (brand_user_id, advertiser_id, advertiser_name, store_id, store_name, gmv_max_available, selected)
         VALUES (?, ?, ?, ?, ?, true, true)
         ON CONFLICT (brand_user_id, advertiser_id, store_id) DO UPDATE SET advertiser_name = EXCLUDED.advertiser_name, store_name = EXCLUDED.store_name`
      )
      .run(brandUserId, a.id, a.name, STORE.id, STORE.name);
  }

  const now = nowMYT();
  const rows: RoomRow[] = [];
  const accIdx = (acc: string) => Math.max(0, DEMO_ACCOUNTS.indexOf(acc));
  const mk = (p: {
    acc: string; adv: number; room: string; status: "ONGOING" | "END";
    launched: Date; secs: number; views: number; cost: number; gmv: number; roi: number; orders: number;
  }): RoomRow => ({
    advertiser_id: ADV[p.adv].id,
    advertiser_name: ADV[p.adv].name,
    store_id: STORE.id,
    campaign_id: `DEMO-CMP-${String(accIdx(p.acc) + 1).padStart(3, "0")}`,
    campaign_name: `${brand} LIVE GMV Max — ${p.acc}`,
    room_id: p.room,
    tt_account_name: p.acc,
    live_name: `${brand} LIVE bersama @${p.acc}`,
    live_status: p.status,
    launched_at: ts(p.launched),
    ended_at: p.status === "END" ? ts(new Date(p.launched.getTime() + p.secs * 1000)) : null,
    duration: fmtDur(p.secs),
    live_views: p.views,
    cost: Math.round(p.cost * 100) / 100,
    gross_revenue: Math.round(p.gmv * 100) / 100,
    roi: Math.round(p.roi * 100) / 100,
    orders: p.orders,
  });

  // 13 days of history + today's finished slots.
  for (let back = 13; back >= 0; back--) {
    const day = new Date(now.getTime() - back * 86400_000);
    const d = ymd(day);
    if (d === DEMO_SAMPLE_DAY) continue; // the owner's real sample covers this day
    DEMO_SLOTS.forEach((slot, si) => {
      const r = rng(`${brandUserId}:${d}:${si}`);
      const count = 1 + Math.floor(r() * 3);
      const used = new Set<number>();
      for (let k = 0; k < count; k++) {
        let ai = Math.floor(r() * DEMO_ACCOUNTS.length);
        while (used.has(ai)) ai = (ai + 1) % DEMO_ACCOUNTS.length;
        used.add(ai);
        const launched = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), slot.start, Math.floor(r() * 20), 0));
        const secs = slot.hours * 3600 + Math.floor((r() - 0.5) * 900);
        if (launched.getTime() + secs * 1000 > now.getTime()) continue; // not finished yet
        const views = 150 + Math.floor(r() * 1050);
        const cost = r() < 0.12 ? r() : 20 + r() * 230;
        const roi = cost < 1 ? 0 : r() < 0.2 ? 0 : 1 + r() * 6;
        const gmv = Math.round(cost * roi);
        rows.push(mk({
          acc: DEMO_ACCOUNTS[ai], adv: ai % 2, room: `DEMO-${d.replace(/-/g, "")}-${si}${k}`,
          status: "END", launched, secs, views, cost, gmv, roi,
          orders: gmv > 0 ? Math.max(1, Math.round(gmv / 85)) : 0,
        }));
      }
    });
  }

  // The owner's real 12/12 5pm sample, exactly.
  OWNER_SAMPLE.forEach((s, i) => {
    rows.push(mk({
      acc: s.acc, adv: i % 2, room: `DEMO-20261212-5PM-${i + 1}`, status: "END",
      launched: parseWall(`${DEMO_SAMPLE_DAY} ${s.start}`)!, secs: durationToSeconds(s.dur),
      views: s.views, cost: s.cost, gmv: s.gmv, roi: s.roi, orders: s.orders,
    }));
  });

  // Three rooms live right now.
  const live = [
    { acc: "lovelyn.shop1", mins: 47, adv: 0 },
    { acc: "zacyani", mins: 92, adv: 1 },
    { acc: "sharingbyheza", mins: 18, adv: 0 },
  ];
  live.forEach((l, i) => {
    const f = l.mins / 60;
    const cost = 22 * f + i * 3.4;
    const roi = [4.12, 2.86, 0][i];
    rows.push(mk({
      acc: l.acc, adv: l.adv, room: `DEMO-LIVE-${i + 1}`, status: "ONGOING",
      launched: new Date(now.getTime() - l.mins * 60_000), secs: l.mins * 60,
      views: Math.round(180 * f + 40 * i), cost, gmv: Math.round(cost * roi), roi,
      orders: Math.round((cost * roi) / 80),
    }));
  });

  // Respect the picker: unticked demo ad accounts contribute nothing.
  const picked = new Set(
    (await db
      .prepare("SELECT advertiser_id FROM tiktok_ads_links WHERE brand_user_id = ? AND selected")
      .all<{ advertiser_id: string }>(brandUserId)).map((r) => r.advertiser_id)
  );
  const kept = rows.filter((r) => picked.has(r.advertiser_id));

  await db.prepare("DELETE FROM tiktok_live_rooms WHERE brand_user_id = ? AND demo").run(brandUserId);
  await upsertRooms(brandUserId, kept, true);
  return kept.length;
}

/**
 * Whether this brand login may ever hold DEMO data (users.brand_demo — only
 * the showcase BRD-001). Every other brand stays empty until a real TikTok
 * connection exists.
 */
export async function demoAllowed(brandUserId: number): Promise<boolean> {
  const r = await db
    .prepare("SELECT brand_demo FROM users WHERE id = ? AND role = 'brand'")
    .get<{ brand_demo: boolean }>(brandUserId);
  return !!r?.brand_demo;
}

/** Start (or restart) a demo connection for a demo-flagged brand. */
export async function connectDemo(brandUserId: number): Promise<void> {
  if (!(await demoAllowed(brandUserId))) throw new Error("Brand ini bukan akaun DEMO.");
  await db
    .prepare(
      `INSERT INTO tiktok_ads_connections (brand_user_id, demo, scope, connected_at)
       VALUES (?, true, 'DEMO', now())
       ON CONFLICT (brand_user_id) DO UPDATE SET demo = true, access_token_enc = NULL, scope = 'DEMO',
         connected_at = now(), last_error = NULL, sync_lock_until = NULL`
    )
    .run(brandUserId);
  await syncBrand(brandUserId);
}

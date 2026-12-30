import crypto from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import db from "@/lib/db";
import { decryptToken } from "@/lib/tiktokAds";
import { sealToken } from "@/lib/shopConnect";
import { ShopError, exchangeShopCode, refreshShopToken, shopAppKey, shopFetch } from "@/lib/tiktokShop";

/**
 * Current viewers of an ongoing LIVE — TikTok Shop CREATOR API (docs: creator-authorization-guide,
 * get-live-room-core-stats-202502, get-live-room-view-trends-202502). READ only.
 * TikTok answers only for LIVEs of the account that agreed, so each account authorises once, through an
 * invite link that carries the brand (the account holder has no login here).
 */
export const LIVE_SCOPE = "creator.data.live.read.public";

const key = () => new TextEncoder().encode(`tts-creator:${process.env.JWT_SECRET || "dev-secret-change-me-please-32chars-min"}`);

/** Invite code → TikTok's consent page with a fresh signed state; null = unknown / expired code. */
export async function creatorAuthUrl(code: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(code)) return null;
  const inv = await db.prepare("SELECT brand_user_id FROM tiktok_creator_invites WHERE code = ? AND expires_at > now()")
    .get<{ brand_user_id: number }>(code);
  if (!inv) return null;
  const state = await new SignJWT({ bid: Number(inv.brand_user_id), p: "creator", n: crypto.randomBytes(8).toString("hex") })
    .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("30m").sign(key());
  return `https://shop.tiktok.com/alliance/creator/auth?${new URLSearchParams({ app_key: shopAppKey(), state })}`;
}

export async function verifyCreatorState(state: string | null): Promise<number | null> {
  if (!state) return null;
  try {
    const { payload } = await jwtVerify(state, key());
    const bid = Number(payload.bid);
    return payload.p === "creator" && Number.isInteger(bid) ? bid : null;
  } catch {
    return null;
  }
}

/** Consent code → stored token. Throws ShopError when TikTok refuses; "scope" / "type" = agreed, but not usable. */
export async function saveCreator(bid: number, code: string): Promise<{ name: string | null; problem: "scope" | "type" | null }> {
  const t = await exchangeShopCode(code);
  const name = t.seller_name || null;
  if (t.user_type !== 1 || !t.open_id) return { name, problem: "type" };
  if (!t.granted_scopes.includes(LIVE_SCOPE)) return { name, problem: "scope" };
  const s = sealToken(t);
  await db
    .prepare(
      `INSERT INTO tiktok_creator_tokens (brand_user_id, open_id, name, access_token_enc, refresh_token_enc, access_expires_at,
         refresh_expires_at, granted_scopes, app_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (brand_user_id, open_id) DO UPDATE SET name = EXCLUDED.name, access_token_enc = EXCLUDED.access_token_enc,
         refresh_token_enc = EXCLUDED.refresh_token_enc, access_expires_at = EXCLUDED.access_expires_at,
         refresh_expires_at = EXCLUDED.refresh_expires_at, granted_scopes = EXCLUDED.granted_scopes,
         app_key = EXCLUDED.app_key, last_error = NULL, connected_at = now()`
    )
    .run(bid, t.open_id, name, s.access_token_enc, s.refresh_token_enc, s.access_expires_at, s.refresh_expires_at, s.granted_scopes, s.app_key);
  return { name, problem: null };
}

type Row = { open_id: string; name: string | null; access_token_enc: string; refresh_token_enc: string; soon: boolean };

async function tokenOf(bid: number, r: Row): Promise<string> {
  if (!r.soon) return decryptToken(r.access_token_enc);
  const t = await refreshShopToken(decryptToken(r.refresh_token_enc));
  const s = sealToken(t);
  await db
    .prepare(
      `UPDATE tiktok_creator_tokens SET access_token_enc = ?, refresh_token_enc = ?, access_expires_at = ?, refresh_expires_at = ?,
         granted_scopes = COALESCE(?, granted_scopes) WHERE brand_user_id = ? AND open_id = ?`
    )
    .run(s.access_token_enc, s.refresh_token_enc, s.access_expires_at, s.refresh_expires_at, s.granted_scopes, bid, r.open_id);
  return t.access_token;
}

export type LiveNow = { account: string; live: string; live_id: string; current: number | null; peak: number | null; views: number | null; trend: number | null; error: string | null };

/** Test read: every account that agreed × the brand's LIVEs on air now (TikTok refuses rooms of other accounts). */
export async function creatorLiveNow(bid: number): Promise<{ accounts: string[]; onAir: string[]; rows: LiveNow[] }> {
  const accs = await db
    .prepare(
      `SELECT open_id, name, access_token_enc, refresh_token_enc, access_expires_at < now() + interval '1 hour' AS soon
         FROM tiktok_creator_tokens WHERE brand_user_id = ? ORDER BY connected_at DESC LIMIT 5`
    )
    .all<Row>(bid);
  const lives = await db
    .prepare(
      `SELECT live_id, creator_username AS u FROM tiktok_shop_lives
        WHERE brand_user_id = ? AND NOT demo AND ended_at IS NULL AND synced_at > now() - interval '90 minutes'
        ORDER BY (account_type = 'AFFILIATE_ACCOUNTS'), started_at DESC LIMIT 12`
    )
    .all<{ live_id: string; u: string | null }>(bid);
  const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const rows: LiveNow[] = [];
  for (const a of accs) {
    const account = a.name || `…${a.open_id.slice(-6)}`;
    const base = { account, current: null, peak: null, views: null, trend: null };
    let token: string;
    try {
      token = await tokenOf(bid, a);
    } catch (e) {
      rows.push({ ...base, live: "-", live_id: "", error: msg(e) });
      continue;
    }
    for (const l of lives) {
      const live = l.u || l.live_id;
      try {
        const p = `/analytics/202502/live_rooms/${encodeURIComponent(l.live_id)}`;
        const s = (await shopFetch(`${p}/core_stats`, { token, timeoutMs: 8_000 })).stats ?? {};
        const tr = await shopFetch(`${p}/view_trend_performances`, { token, timeoutMs: 8_000 }).catch(() => null);
        const pts: any[] = (tr?.view_trend_performances ?? []).find((x: any) => x?.stats_type === "TREND_ONLINE_VIEWER")?.data_points ?? [];
        const last = pts.reduce((m: any, x: any) => (!m || Number(x.timestamp) > Number(m.timestamp) ? x : m), null);
        rows.push({ account, live, live_id: l.live_id, current: num(s.current_visitor_count), peak: num(s.peak_concurrent_user_count),
          views: num(s.watch_pv), trend: num(last?.value), error: null });
      } catch (e) {
        rows.push({ ...base, live, live_id: l.live_id, error: msg(e) });
      }
    }
  }
  return { accounts: accs.map((a) => a.name || `…${a.open_id.slice(-6)}`), onAir: lives.map((l) => l.u || l.live_id), rows };
}

const msg = (e: unknown) => (e instanceof ShopError ? `${e.message} (${e.code})` : "Tiada jawapan daripada TikTok").slice(0, 200);

/** Small standalone page (the account holder is not logged in here, so it can't be a dashboard screen). */
export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export function page(title: string, body: string, status = 200, refresh = 0): Response {
  return new Response(
    `<!doctype html><html lang="ms"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">${
      refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ""
    }<title>${esc(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#f8fafc;color:#0f172a}main{max-width:720px;margin:0 auto;padding:32px 16px}h1{font-size:22px;margin:0 0 12px}.c{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin:12px 0}.n{font-size:40px;font-weight:700;line-height:1.1}small{color:#475569}</style></head><body><main><h1>${esc(title)}</h1>${body}</main></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } }
  );
}

import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { FAILS_TO_ALERT } from "@/lib/syncHealth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export type FreshSource = {
  source: "gmvmax" | "shop";
  /** Last successful full sync (ISO, UTC) — every tab. */
  full_ok: string | null;
  /** Last successful LIVE pull (ISO, UTC) — LIVE Sekarang also counts this. */
  live_ok: string | null;
  /** Failed runs in a row (full / LIVE). */
  full_fails: number;
  live_fails: number;
  /** Kind of the last failure: token / scope / rate / other. */
  last_kind: string | null;
  /** The connection must be reconnected (revoked / expired / refused token). */
  reauth: boolean;
  /** "Putuskan" that kept the data: paused on purpose until "Sambung semula" (not an alarm). */
  paused: boolean;
};

/**
 * "Dikemas kini X minit lalu" tag on every brand tab: the last SUCCESSFUL sync per connected
 * source (GMV Max, Seller Center) from sync_health (lib/syncHealth.ts), falling back to the
 * connection's own stamp; plus what makes it red (reconnect needed, failures in a row).
 */
export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  try {
    const rows = await db
      .prepare(
        `SELECT 'gmvmax' AS source, c.demo,
                COALESCE(f.last_ok_at, CASE WHEN c.last_sync_ok OR c.demo THEN c.last_sync_at END) AS full_ok,
                l.last_ok_at AS live_ok, COALESCE(f.consec_fails, 0) AS full_fails, COALESCE(l.consec_fails, 0) AS live_fails,
                CASE WHEN COALESCE(l.last_fail_at, '-infinity') > COALESCE(f.last_fail_at, '-infinity') THEN l.last_kind ELSE f.last_kind END AS last_kind,
                (NOT c.demo AND c.access_token_enc IS NULL AND c.disconnected_at IS NULL) AS reauth,
                (NOT c.demo AND c.access_token_enc IS NULL AND c.disconnected_at IS NOT NULL) AS paused
           FROM tiktok_ads_connections c
           LEFT JOIN sync_health f ON f.brand_user_id = c.brand_user_id AND f.source = 'gmvmax' AND f.job = 'full'
           LEFT JOIN sync_health l ON l.brand_user_id = c.brand_user_id AND l.source = 'gmvmax' AND l.job = 'live'
          WHERE c.brand_user_id = ?
         UNION ALL
         SELECT 'shop', c.demo,
                COALESCE(f.last_ok_at, CASE WHEN c.last_sync_ok OR c.demo THEN c.last_sync_at END),
                l.last_ok_at, COALESCE(f.consec_fails, 0), COALESCE(l.consec_fails, 0),
                CASE WHEN COALESCE(l.last_fail_at, '-infinity') > COALESCE(f.last_fail_at, '-infinity') THEN l.last_kind ELSE f.last_kind END,
                (NOT c.demo AND (c.revoked_at IS NOT NULL OR c.access_token_enc IS NULL
                  OR (c.refresh_expires_at IS NOT NULL AND c.refresh_expires_at < now()) OR c.reauth_reason IS NOT NULL)),
                false
           FROM tiktok_shop_connections c
           LEFT JOIN sync_health f ON f.brand_user_id = c.brand_user_id AND f.source = 'shop' AND f.job = 'full'
           LEFT JOIN sync_health l ON l.brand_user_id = c.brand_user_id AND l.source = 'shop' AND l.job = 'live'
          WHERE c.brand_user_id = ? AND (c.demo OR c.access_token_enc IS NOT NULL OR c.revoked_at IS NOT NULL)`
      )
      .all<{
        source: FreshSource["source"]; demo: boolean; full_ok: string | Date | null; live_ok: string | Date | null;
        full_fails: number; live_fails: number; last_kind: string | null; reauth: boolean; paused: boolean;
      }>(bid, bid);
    const iso = (v: string | Date | null) => (v == null ? null : new Date(v).toISOString());
    const sources: FreshSource[] = rows.map((r) => ({
      source: r.source, full_ok: iso(r.full_ok), live_ok: iso(r.live_ok),
      full_fails: Number(r.full_fails) || 0, live_fails: Number(r.live_fails) || 0,
      last_kind: r.last_kind, reauth: !!r.reauth, paused: !!r.paused,
    }));
    return NextResponse.json({ sources, fails_red: FAILS_TO_ALERT }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ sources: [], fails_red: FAILS_TO_ALERT });
  }
}

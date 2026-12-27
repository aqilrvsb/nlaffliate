import db from "@/lib/db";
import { backfillQueue } from "@/lib/backfill";
import { DEVICE_SQL } from "@/lib/waDefaultDevice";

/**
 * Onboarding status of brand logins: the "Mula di sini" checklist on the brand dashboard and the
 * status line + "belum lengkap" filter in Admin → List Brand read the same steps, so they agree.
 *
 *   shop  Seller Center connected with a shop picked
 *   ads   TikTok Ads connected, at least one ad account ticked, none left unticked in the BC
 *   gmv   a ticked ad account linked to the shop, GMV Max available for it
 *   wa    a WhatsApp LIVE report switched on (PeningBot instance + at least one group) — optional:
 *         shown, but not needed for "lengkap" (most brands have none yet; it would hide who is stuck)
 *   data  first data in: a successful sync of either source
 * The 90-day back-fill is shown beside it (running / in the queue / done), not as a step.
 * Notes are fixed Bahasa Melayu templates ("{n}" filled from vars) so the brand UI can translate them with
 * t(note, vars); detail is raw text (the shop name), never translated.
 */
export type StepKey = "shop" | "ads" | "gmv" | "wa" | "data";
export type StepState = "ok" | "todo" | "warn";
export type Step = {
  key: StepKey; state: StepState; note: string | null;
  vars?: Record<string, number>; detail?: string | null; optional?: boolean;
};
export type BackfillInfo = { status: "none" | "running" | "pending" | "done"; queued: number | null };
export type Onboarding = {
  bid: number; steps: Step[]; complete: boolean; next: StepKey | null;
  backfill: { ads: BackfillInfo; shop: BackfillInfo };
};

type Row = {
  bid: number;
  shop_row: boolean; shop_conn: boolean; shop_demo: boolean | null; shop_name: string | null; shop_ok: boolean | null;
  shop_synced: boolean; shop_reauth: string | null; shop_revoked: boolean; shop_hist: string | null; shop_error: string | null;
  ads_row: boolean; ads_conn: boolean; ads_demo: boolean | null; ads_ok: boolean | null; ads_synced: boolean;
  ads_hist: string | null; ads_error: string | null;
  acc_sel: number; acc_ttam: number; gmv_links: number; gmv_avail: number; unauth: boolean; access_lost: boolean;
  wa_rows: number; wa_on: boolean; wa_ready: boolean;
};

const STATUS_SQL = `
  SELECT u.id AS bid,
         (s.brand_user_id IS NOT NULL) AS shop_row,
         (s.demo OR (s.access_token_enc IS NOT NULL AND s.revoked_at IS NULL)) AS shop_conn, s.demo AS shop_demo,
         (SELECT sh.shop_name FROM tiktok_shop_shops sh WHERE sh.brand_user_id = u.id AND sh.selected LIMIT 1) AS shop_name,
         s.last_sync_ok AS shop_ok, (s.last_sync_at IS NOT NULL) AS shop_synced, s.reauth_reason AS shop_reauth,
         (s.revoked_at IS NOT NULL) AS shop_revoked, s.history_status AS shop_hist, left(s.last_error, 160) AS shop_error,
         (a.brand_user_id IS NOT NULL) AS ads_row, COALESCE(a.demo OR a.access_token_enc IS NOT NULL, false) AS ads_conn,
         a.demo AS ads_demo, a.last_sync_ok AS ads_ok, (a.last_sync_at IS NOT NULL) AS ads_synced,
         a.history_status AS ads_hist, left(a.last_error, 160) AS ads_error,
         (SELECT COUNT(*) FROM tiktok_ads_links l WHERE l.brand_user_id = u.id AND l.selected)::int AS acc_sel,
         -- TTAM-only ad accounts (no shop, so never "ticked" for GMV Max) count as connected accounts too
         (SELECT COUNT(*) FROM tiktok_ads_links l WHERE l.brand_user_id = u.id AND l.ttam_linked AND NOT l.selected)::int AS acc_ttam,
         (SELECT COUNT(*) FROM tiktok_ads_links l WHERE l.brand_user_id = u.id AND l.selected AND l.store_id <> '')::int AS gmv_links,
         (SELECT COUNT(*) FROM tiktok_ads_links l
           WHERE l.brand_user_id = u.id AND l.selected AND l.store_id <> '' AND l.gmv_max_available)::int AS gmv_avail,
         EXISTS (SELECT 1 FROM brand_access_alerts x
                  WHERE x.brand_user_id = u.id AND x.resolved_at IS NULL AND x.kind = 'unauthorized') AS unauth,
         EXISTS (SELECT 1 FROM brand_access_alerts x
                  WHERE x.brand_user_id = u.id AND x.resolved_at IS NULL AND x.kind IN ('token', 'scope', 'account')) AS access_lost,
         (SELECT COUNT(*) FROM wa_live_reports w WHERE w.brand_user_id = u.id)::int AS wa_rows,
         EXISTS (SELECT 1 FROM wa_live_reports w WHERE w.brand_user_id = u.id AND w.mode <> 'off') AS wa_on,
         EXISTS (SELECT 1 FROM wa_live_reports w
                  WHERE w.brand_user_id = u.id AND w.mode <> 'off' AND ${DEVICE_SQL("w")} IS NOT NULL
                    AND jsonb_typeof(w.groups) = 'array' AND jsonb_array_length(w.groups) > 0) AS wa_ready
    FROM users u
    LEFT JOIN tiktok_shop_connections s ON s.brand_user_id = u.id
    LEFT JOIN tiktok_ads_connections a ON a.brand_user_id = u.id
   WHERE u.role = 'brand'`;

function stepsOf(r: Row): Step[] {
  const shop: Step = !r.shop_conn
    ? { key: "shop", state: r.shop_revoked || r.shop_reauth ? "warn" : "todo",
        note: r.shop_revoked || r.shop_reauth ? "Perlu sambung semula Seller Center" : "Belum disambung" }
    : !r.shop_name ? { key: "shop", state: "warn", note: "Disambung — pilih kedai" }
    : r.shop_reauth ? { key: "shop", state: "warn", note: "Perlu sambung semula Seller Center" }
    : r.shop_ok === false ? { key: "shop", state: "warn", note: "Ralat segerak Seller Center" }
    : { key: "shop", state: "ok", note: null, detail: r.shop_name };
  const ads: Step = !r.ads_conn
    ? { key: "ads", state: r.ads_row ? "warn" : "todo", note: r.ads_row ? "Diputuskan — sambung semula TikTok Ads" : "Belum disambung" }
    : r.access_lost ? { key: "ads", state: "warn", note: "Akses TikTok Ads hilang — sambung semula" }
    : r.acc_sel + r.acc_ttam === 0 ? { key: "ads", state: "warn", note: "Tiada akaun iklan ditanda" }
    : r.unauth ? { key: "ads", state: "warn", note: "Ada akaun iklan belum ditanda — sambung semula & tanda SEMUA" }
    : r.ads_ok === false ? { key: "ads", state: "warn", note: "Ralat segerak TikTok Ads" }
    : { key: "ads", state: "ok", note: "{n} akaun iklan", vars: { n: r.acc_sel + r.acc_ttam } };
  const gmv: Step = r.ads_conn && r.acc_sel === 0 && r.acc_ttam > 0
    ? { key: "gmv", state: "todo", note: "Akaun TTAM sahaja — GMV Max perlu akaun iklan yang dipautkan pada kedai TikTok Shop" }
    : !r.ads_conn || r.acc_sel === 0
    ? { key: "gmv", state: "todo", note: r.ads_conn ? "Selepas akaun iklan ditanda" : "Selepas TikTok Ads disambung" }
    : r.gmv_links === 0 ? { key: "gmv", state: "warn", note: "Akaun iklan belum dipautkan pada kedai TikTok Shop" }
    : r.gmv_avail === 0 ? { key: "gmv", state: "warn", note: "GMV Max belum tersedia untuk kedai ini" }
    : { key: "gmv", state: "ok", note: "{n} akaun GMV Max", vars: { n: r.gmv_avail } };
  const wa: Step = r.wa_ready ? { key: "wa", state: "ok", note: null, optional: true }
    : r.wa_on ? { key: "wa", state: "warn", note: "Hidup tetapi tiada instance PeningBot / group", optional: true }
    : { key: "wa", state: "todo", note: r.wa_rows ? "Dimatikan" : "Belum ditetapkan", optional: true };
  // a sync with nothing to read (no ad account ticked, no shop picked) is not "first data in"
  const anyOk = (r.ads_synced && r.ads_ok === true && r.acc_sel + r.acc_ttam > 0) || (r.shop_synced && r.shop_ok === true && !!r.shop_name);
  const data: Step = anyOk ? { key: "data", state: "ok", note: null }
    : (r.ads_synced && r.ads_ok === false) || (r.shop_synced && r.shop_ok === false)
      ? { key: "data", state: "warn", note: "Segerak pertama gagal — lihat Sambungan" }
      : { key: "data", state: "todo",
          note: (r.ads_conn && r.acc_sel + r.acc_ttam > 0) || (r.shop_conn && r.shop_name) ? "Menunggu segerak pertama (10–15 min)" : "Selepas sambungan" };
  return [shop, ads, gmv, wa, data];
}

const histOf = (s: string | null): BackfillInfo["status"] =>
  s === "done" ? "done" : s === "running" ? "running" : s === "pending" ? "pending" : "none";

/** Every brand login (or the given ones). */
export async function onboardingStatus(bids?: number[]): Promise<Map<number, Onboarding>> {
  const rows = bids?.length
    ? await db.prepare(`${STATUS_SQL} AND u.id = ANY(?::bigint[])`).all<Row>(`{${bids.join(",")}}`)
    : await db.prepare(STATUS_SQL).all<Row>();
  const [qa, qs] = [await backfillQueue("ads").catch(() => []), await backfillQueue("shop").catch(() => [])];
  const out = new Map<number, Onboarding>();
  for (const r of rows) {
    const bid = Number(r.bid);
    const steps = stepsOf(r);
    const next = steps.find((s) => s.state !== "ok" && !s.optional)?.key ?? null;
    const a = qa.find((q) => q.bid === bid), s = qs.find((q) => q.bid === bid);
    out.set(bid, {
      bid, steps, complete: !next, next,
      backfill: {
        ads: { status: r.ads_conn ? histOf(a ? a.status : r.ads_hist) : "none", queued: a?.pos ?? null },
        shop: { status: r.shop_conn ? histOf(r.shop_hist) : "none", queued: s?.pos ?? null },
      },
    });
  }
  return out;
}

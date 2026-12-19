import db from "@/lib/db";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { scopeOk } from "@/lib/adsWrite";
import { localParts, validTz } from "@/lib/roiProtection";
import type { CampaignState } from "@/lib/adsGmv";

/**
 * Product GMV Max "boost" sessions (TikTok API v1.3):
 *   max delivery   bid_type NO_BID          one product, extra daily budget, chases revenue not ROI
 *   creative boost bid_type CREATIVE_NO_BID one video, extra daily budget paced over the schedule
 * Both budgets are on top of the campaign and are NOT covered by ROI protection; a campaign with
 * a product on max delivery is not eligible for ROI protection at all.
 *
 *   list    GET  /campaign/gmv_max/session/list/    active sessions only
 *   create  POST /campaign/gmv_max/session/create/  { advertiser_id, campaign_id, store_id, session }
 *   update  POST /campaign/gmv_max/session/update/  { advertiser_id, campaign_id, store_id, session_id, session }
 *   delete  POST /campaign/gmv_max/session/delete/  { advertiser_id, session_id }
 * Times are "YYYY-MM-DD HH:MM:SS" UTC+0; the UI works in the ad account's time zone.
 * Demo brands: sessions come from their own rehearsals in the audit log (nothing reaches TikTok).
 */

export type SessionAction = "session_create" | "session_update" | "session_delete";
export const SESSION_ACTIONS: SessionAction[] = ["session_create", "session_update", "session_delete"];

export type BoostSession = {
  session_id: string; kind: "max_delivery" | "creative_boost"; spu_id: string | null; item_id: string | null;
  budget: number | null; schedule_type: string; start_local: string | null; end_local: string | null;
};
export type SessionList = { sessions: BoostSession[]; source: "tiktok" | "demo" | "none"; tz: string; note: string | null };

const BAD_CREATIVE = new Set(["AUTHORIZATION_NEEDED", "EXCLUDED", "REJECTED", "UNAVAILABLE"]);
const ID_RX = /^(\d{5,25}|DEMO-[A-Z]+-\d+)$/;
export const LOCAL_RX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

export async function accountTz(bid: number, adv: string): Promise<string> {
  const r = await db.prepare("SELECT timezone FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ?")
    .get<{ timezone: string | null }>(bid, adv);
  return validTz(r?.timezone);
}

/** Minutes the zone is ahead of UTC at this instant. */
function offsetMin(at: Date, tz: string): number {
  const p = localParts(at, tz);
  const asUtc = Date.parse(`${p.day}T${p.time}:00Z`);
  return Math.round((asUtc - Math.floor(at.getTime() / 60000) * 60000) / 60000);
}
/** "2026-12-20T21:00" in the account zone → Date. */
export function localToDate(local: string, tz: string): Date {
  const guess = new Date(`${local}:00Z`);
  return new Date(guess.getTime() - offsetMin(guess, tz) * 60000);
}
export const utcString = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
/** TikTok "YYYY-MM-DD HH:MM:SS" (UTC) → "YYYY-MM-DD HH:MM" in the account zone. */
export function utcToLocal(s: unknown, tz: string): string | null {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s)) return null;
  const p = localParts(new Date(`${s.slice(0, 19).replace(" ", "T")}Z`), tz);
  return `${p.day} ${p.time}`;
}

/** Demo: sessions rebuilt from the brand's rehearsals (create → update → delete). */
async function demoSessions(bid: number, cid: string, tz: string): Promise<BoostSession[]> {
  const rows = await db
    .prepare(
      `SELECT id, action, after FROM ads_write_audit
        WHERE brand_user_id = ? AND platform = 'gmv_max' AND object_id = ? AND status = 'dry_run'
          AND action IN ('session_create', 'session_update', 'session_delete') AND at > now() - interval '30 days'
        ORDER BY at`
    )
    .all<{ id: number; action: string; after: any }>(bid, cid);
  const m = new Map<string, BoostSession>();
  const endOf = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(v) ? v : null);
  for (const r of rows) {
    const a = r.after ?? {};
    if (r.action === "session_create") {
      const id = `DEMO-SES-${r.id}`;
      m.set(id, {
        session_id: id, kind: a.kind === "creative_boost" ? "creative_boost" : "max_delivery", spu_id: a.spu_id ?? null,
        item_id: a.item_id ?? null, budget: a.budget == null ? null : Number(a.budget),
        schedule_type: endOf(a.end_local) ? "SCHEDULE_START_END" : "SCHEDULE_FROM_NOW", start_local: a.start_local ?? null, end_local: endOf(a.end_local),
      });
    } else if (r.action === "session_update" && m.has(a.session_id)) {
      const s = m.get(a.session_id)!;
      if (a.budget != null) s.budget = Number(a.budget);
      if ("end_local" in a) { s.end_local = endOf(a.end_local); s.schedule_type = s.end_local ? "SCHEDULE_START_END" : "SCHEDULE_FROM_NOW"; }
    } else if (r.action === "session_delete") {
      m.delete(a.session_id);
    }
  }
  const now = new Date();
  return [...m.values()].filter((s) => !s.end_local || localToDate(s.end_local.replace(" ", "T"), tz) > now);
}

/** Active sessions of one Product campaign: TikTok's list (scope allowing), or the demo rehearsals. */
export async function listSessions(bid: number, s: CampaignState): Promise<SessionList> {
  const tz = await accountTz(bid, s.advertiser_id);
  if (s.type !== "PRODUCT") return { sessions: [], source: "none", tz, note: "Boost hanya untuk kempen Product GMV Max." };
  if (s.source === "demo") return { sessions: await demoSessions(bid, s.campaign_id, tz), source: "demo", tz, note: null };
  const conn = await db.prepare("SELECT access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ? AND NOT demo")
    .get<{ access_token_enc: string | null }>(bid);
  if (!conn?.access_token_enc || !(await scopeOk(bid, "gmv_max")).ok)
    return { sessions: [], source: "none", tz, note: "Sambung semula akaun iklan TikTok untuk melihat dan mengurus sesi boost." };
  try {
    const token = decryptToken(conn.access_token_enc);
    const d = await withTtContext(bid, "ui", 15_000, () =>
      ttFetch("/campaign/gmv_max/session/list/", { token, bigIntSafe: true, query: { advertiser_id: s.advertiser_id, campaign_id: s.campaign_id } }));
    const list: any[] = Array.isArray(d?.session_list) ? d.session_list : [];
    return {
      sessions: list.map((x) => ({
        session_id: String(x.session_id), kind: x.bid_type === "CREATIVE_NO_BID" ? "creative_boost" : "max_delivery",
        spu_id: x.product_list?.[0]?.spu_id ? String(x.product_list[0].spu_id) : null,
        item_id: x.item_id ? String(x.item_id) : null, budget: x.budget == null ? null : Number(x.budget),
        schedule_type: String(x.schedule_type ?? "SCHEDULE_FROM_NOW"),
        start_local: utcToLocal(x.schedule_start_time, tz), end_local: utcToLocal(x.schedule_end_time, tz),
      })),
      source: "tiktok", tz, note: null,
    };
  } catch {
    return { sessions: [], source: "none", tz, note: "Sesi boost tidak dapat dibaca dari TikTok sekarang — cuba lagi sebentar." };
  }
}

type SessionPlan = {
  before: Record<string, unknown>; after: Record<string, unknown>; warnings: string[];
  path: string; body: Record<string, unknown>; endsProtection: boolean;
};

/** End time typed in the account zone → TikTok string; null = no end ("berterusan"). Throws on a past time. */
function endTime(v: unknown, tz: string): { utc: string | null; local: string | null } {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) return { utc: null, local: null };
  if (!LOCAL_RX.test(s)) throw new Error("Masa tamat tidak sah.");
  const d = localToDate(s, tz);
  if (d.getTime() < Date.now() + 10 * 60_000) throw new Error("Masa tamat mesti sekurang-kurangnya 10 minit dari sekarang.");
  return { utc: utcString(d), local: s.replace("T", " ") };
}

function budgetOf(v: unknown): number {
  const b = Math.round(Number(v) * 100) / 100;
  if (!(b > 0)) throw new Error("Jumlah sesi mesti lebih daripada 0.");
  return b;
}

/** Validate one boost action and build its TikTok request. Throws Error(message) for the user. */
export async function planSession(bid: number, s: CampaignState, action: SessionAction, value: any): Promise<SessionPlan> {
  if (s.type !== "PRODUCT") throw new Error("Boost hanya untuk kempen Product GMV Max.");
  if (!s.store_id) throw new Error("Kedai kempen ini belum diketahui — cuba selepas kemas kini seterusnya.");
  const base = { advertiser_id: s.advertiser_id, campaign_id: s.campaign_id, store_id: s.store_id };
  const list = await listSessions(bid, s);
  const tz = list.tz;
  const warnings: string[] = [];
  const minNote = s.currency === "USD" ? null : "Minimum TikTok ialah USD 10 sehari (setara dalam mata wang akaun) — TikTok akan menolak bajet yang lebih rendah.";

  if (action === "session_create") {
    if (s.status !== "ENABLE") throw new Error("Kempen mesti aktif untuk mula boost.");
    const kind = value?.kind === "creative_boost" ? "creative_boost" : value?.kind === "max_delivery" ? "max_delivery" : null;
    if (!kind) throw new Error("Permintaan tidak sah.");
    let spu = String(value?.spu_id ?? "");
    const item = kind === "creative_boost" ? String(value?.item_id ?? "") : null;
    const budget = budgetOf(value?.budget);
    if (s.currency === "USD" && budget < 10) throw new Error("Jumlah sesi mesti sekurang-kurangnya USD 10.");
    const end = endTime(value?.end_local, tz);
    let productName: string | null = null, videoTitle: string | null = null;

    if (kind === "max_delivery") {
      if (s.bid_type === "NO_BID") throw new Error("Kempen ini sudah Max Delivery penuh — sesi max delivery hanya untuk kempen ROI target.");
      if (!ID_RX.test(spu)) throw new Error("Pilih produk.");
      const p = await db
        .prepare(`SELECT product_name FROM tiktok_gmv_product_daily WHERE brand_user_id = ? AND campaign_id = ? AND item_group_id = ? ORDER BY stat_date DESC LIMIT 1`)
        .get<{ product_name: string | null }>(bid, s.campaign_id, spu);
      if (!p) throw new Error("Produk ini tiada dalam kempen ini.");
      productName = p.product_name;
      if (list.sessions.some((x) => x.kind === "max_delivery" && x.spu_id === spu)) throw new Error("Produk ini sudah ada sesi max delivery aktif.");
      if (list.sessions.some((x) => x.kind === "creative_boost" && x.spu_id === spu))
        throw new Error("Produk ini ada video dalam creative boost — max delivery tidak dibenarkan serentak. Tamatkan creative boost dahulu.");
      warnings.push("Semasa max delivery aktif, bajet ROI target tidak digunakan untuk produk ini — ia dibelanjakan dengan bajet sesi sahaja.");
      warnings.push("Max delivery mengejar jualan maksimum, bukan ROI — ROAS produk ini biasanya lebih rendah.");
    } else {
      if (!item || !ID_RX.test(item)) throw new Error("Permintaan tidak sah.");
      const rows = await db
        .prepare(`SELECT item_group_id, title, delivery_status FROM tiktok_gmv_creatives WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ? AND item_id = ?`)
        .all<{ item_group_id: string | null; title: string | null; delivery_status: string | null }>(bid, s.advertiser_id, s.campaign_id, item);
      if (!rows.length) throw new Error("Video ini tiada dalam kempen ini.");
      const st = rows.find((r) => r.delivery_status)?.delivery_status ?? null;
      if (st && BAD_CREATIVE.has(st)) throw new Error("Video yang perlu kebenaran, dibuang, ditolak atau tidak tersedia tidak boleh di-boost.");
      const spus = [...new Set(rows.map((r) => r.item_group_id).filter((x): x is string => !!x && x !== "-1"))];
      if (!spu) spu = spus[0] ?? "";
      if (!spus.includes(spu)) throw new Error("Produk bagi video ini belum diketahui — cuba selepas kemas kini seterusnya.");
      videoTitle = rows.find((r) => r.title)?.title ?? item;
      const p = await db
        .prepare(`SELECT product_name FROM tiktok_gmv_product_daily WHERE brand_user_id = ? AND campaign_id = ? AND item_group_id = ? ORDER BY stat_date DESC LIMIT 1`)
        .get<{ product_name: string | null }>(bid, s.campaign_id, spu);
      productName = p?.product_name ?? null;
      if (list.sessions.some((x) => x.kind === "max_delivery" && x.spu_id === spu))
        throw new Error("Produk video ini sedang guna max delivery — creative boost tidak dibenarkan serentak.");
      if (list.sessions.some((x) => x.kind === "creative_boost" && x.item_id === item)) throw new Error("Video ini sudah ada sesi creative boost aktif.");
      const boosted = new Set(list.sessions.filter((x) => x.kind === "creative_boost" && x.item_id).map((x) => x.item_id));
      if (boosted.size >= 100) throw new Error("Had 100 video creative boost bagi setiap kempen sudah dicapai.");
      warnings.push("Bajet creative boost diagihkan sepanjang jadual dan berasingan daripada bajet kempen.");
    }
    warnings.push("Bajet boost adalah tambahan dan tidak dilindungi ROI protection.");
    warnings.push("Sesi bermula serta-merta selepas disahkan.");
    if (!end.utc) warnings.push("Tiada masa tamat — sesi berjalan sehingga kempen tamat atau anda menamatkannya.");
    if (minNote) warnings.push(minNote);
    if (list.source === "none" && s.source !== "demo") warnings.push("Senarai sesi sedia ada tidak dapat dibaca — TikTok akan menolak jika sesi bertindih.");
    const session: Record<string, unknown> = {
      bid_type: kind === "creative_boost" ? "CREATIVE_NO_BID" : "NO_BID",
      product_list: [{ spu_id: spu }], budget,
      schedule_type: end.utc ? "SCHEDULE_START_END" : "SCHEDULE_FROM_NOW",
      ...(item ? { item_id: item } : {}),
      ...(end.utc ? { schedule_end_time: end.utc } : {}),
    };
    const nowLocal = localParts(new Date(), tz);
    return {
      before: { boost: "—" },
      after: {
        boost: kind === "creative_boost" ? "CREATIVE_BOOST" : "MAX_DELIVERY", product: productName ?? spu,
        ...(videoTitle ? { video: videoTitle } : {}), budget, end_local: end.local ?? "SCHEDULE_FROM_NOW",
        kind, spu_id: spu, ...(item ? { item_id: item } : {}), start_local: `${nowLocal.day} ${nowLocal.time}`,
      },
      warnings, path: "/campaign/gmv_max/session/create/", body: { ...base, session },
      endsProtection: kind === "max_delivery",
    };
  }

  const sid = String(value?.session_id ?? "");
  if (!ID_RX.test(sid)) throw new Error("Permintaan tidak sah.");
  const cur = list.sessions.find((x) => x.session_id === sid);
  if (!cur && list.source !== "none") throw new Error("Sesi ini sudah tamat atau tidak dijumpai.");

  if (action === "session_update") {
    const session: Record<string, unknown> = {};
    const before: Record<string, unknown> = {}, after: Record<string, unknown> = { session_id: sid };
    if (value?.budget !== undefined && value?.budget !== null && value?.budget !== "") {
      const b = budgetOf(value.budget);
      if (s.currency === "USD" && b < 10) throw new Error("Jumlah sesi mesti sekurang-kurangnya USD 10.");
      if (cur?.budget != null && Math.abs(cur.budget - b) < 0.005) throw new Error("Jumlah sama seperti sekarang.");
      session.budget = b; before.budget = cur?.budget ?? null; after.budget = b;
    }
    if (value?.end_local !== undefined) {
      const end = endTime(value.end_local, tz);
      if ((end.local ?? null) !== (cur?.end_local ?? null)) {
        session.schedule_type = end.utc ? "SCHEDULE_START_END" : "SCHEDULE_FROM_NOW";
        if (end.utc) session.schedule_end_time = end.utc;
        before.end_local = cur?.end_local ?? "SCHEDULE_FROM_NOW"; after.end_local = end.local ?? "SCHEDULE_FROM_NOW";
      }
    }
    if (!Object.keys(session).length) throw new Error("Tiada perubahan.");
    if (minNote && "budget" in session) warnings.push(minNote);
    warnings.push("Bajet boost adalah tambahan dan tidak dilindungi ROI protection.");
    return { before, after, warnings, path: "/campaign/gmv_max/session/update/", body: { ...base, session_id: sid, session }, endsProtection: false };
  }

  // session_delete
  warnings.push(cur?.kind === "creative_boost"
    ? "Video ini kembali kepada penghantaran biasa kempen."
    : "Produk ini kembali ke mod ROI target serta-merta.");
  return {
    before: { boost: cur ? (cur.kind === "creative_boost" ? "CREATIVE_BOOST" : "MAX_DELIVERY") : sid, budget: cur?.budget ?? null },
    after: { boost: "ENDED", session_id: sid },
    warnings, path: "/campaign/gmv_max/session/delete/", body: { advertiser_id: s.advertiser_id, session_id: sid }, endsProtection: false,
  };
}

/** After a live write: TikTok's list again (proves the session exists / is gone). */
export async function verifySessions(token: string, adv: string, cid: string): Promise<unknown> {
  const d = await ttFetch("/campaign/gmv_max/session/list/", { token, bigIntSafe: true, query: { advertiser_id: adv, campaign_id: cid } });
  return { sessions: Array.isArray(d?.session_list) ? d.session_list.length : null };
}


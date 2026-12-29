import db from "@/lib/db";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { scopeOk } from "@/lib/adsWrite";
import { EMOJI, NO_CONN, NO_SCOPE, getConn, smartAccounts, str } from "@/lib/adsSmart";
import { wizardContext, type WizIdentity } from "@/lib/adsWizard";

/**
 * Kolam Audiens (TTAM → Audiens): the ad account's custom audiences, and three writes, each on a human click through
 * lib/adsWrite.ts:
 *   create    POST /dmp/custom_audience/rule/create/       — a rule audience TikTok fills itself (shop buyers, LIVE
 *             viewers, video viewers, ad engagers, Instant Form submitters). No customer file is ever uploaded and no
 *             lead / buyer data is read: TikTok keeps the people, we only see the audience size.
 *   lookalike POST /dmp/custom_audience/lookalike/create/  — people like a seed audience (≥100 people), Malaysia.
 *   delete    POST /dmp/custom_audience/delete/            — removes it (ad groups using it lose it).
 * Rules from TikTok's docs (v1.3): event labels are fixed strings WITH spaces; retention_days 7/14/30/60/90/180 (LIVE /
 * organic video: 7/14/30); event_source_ids required except ENGAGEMENT / LEAD_GENERATION (LEAD_GENERATION must omit
 * it); LIVE / organic video take ≤10 ids and an identity. A new audience takes up to 48 h to fill (is_valid).
 * Demo brands: a fixed list, writes rehearse (dry_run) and never reach TikTok.
 */

export type AudType = "TIKTOK_SHOP" | "ENGAGEMENT_LIVE_VIDEO" | "ENGAGEMENT_ORGANIC_VIDEO" | "ENGAGEMENT" | "LEAD_GENERATION";
/** Set on a type TikTok refuses through the API today (shown greyed out with this reason, refused on the server). */
const API_REFUSED = "TikTok belum menerima audiens jenis ini melalui API — cipta di TikTok Ads Manager buat masa ini.";
export const AUD_TYPES: { key: AudType; label: string; hint: string; events: { key: string; label: string }[]; days: number[]; closed?: string }[] = [
  {
    key: "TIKTOK_SHOP", label: "Aktiviti kedai TikTok Shop", hint: "Orang yang melihat, menambah ke troli atau membeli di kedai anda",
    events: [
      { key: "TIKTOK SHOP COMPLETE PAYMENT", label: "Membeli (bayaran lengkap)" },
      { key: "TIKTOK SHOP INITIATE CHECKOUT", label: "Mula checkout" },
      { key: "TIKTOK SHOP ADD TO CART", label: "Tambah ke troli" },
      { key: "TIKTOK SHOP PAGE VIEW", label: "Lihat halaman kedai / produk" },
    ],
    days: [7, 14, 30, 60, 90, 180],
  },
  {
    // 28 Dec 2026, AITHI: /dmp/custom_audience/rule/create/ answered 40002 "'value' is invalid" for the documented labels of
    // both video types (audits #686–#689: LIVE VIDEO VIEW, ORGANIC VIDEO PLAY 6S / 2S / ENGAGEMENT, TT_USER and BC_AUTH_TT).
    // Closed until TikTok accepts a label; the builder code stays so opening it is one line.
    key: "ENGAGEMENT_LIVE_VIDEO", label: "Penonton LIVE", hint: "Orang yang menonton atau berinteraksi dalam LIVE akaun TikTok anda", closed: API_REFUSED,
    events: [
      { key: "LIVE VIDEO VIEW", label: "Menonton LIVE" },
      { key: "LIVE VIDEO ENGAGEMENT", label: "Berinteraksi dalam LIVE" },
    ],
    days: [7, 14, 30],
  },
  {
    key: "ENGAGEMENT_ORGANIC_VIDEO", label: "Penonton video organik", hint: "Orang yang menonton video biasa (bukan iklan) akaun TikTok anda", closed: API_REFUSED,
    events: [
      { key: "ORGANIC VIDEO PLAY 6S", label: "Menonton 6 saat" },
      { key: "ORGANIC VIDEO PLAY 2S", label: "Menonton 2 saat" },
      { key: "ORGANIC VIDEO PLAY OVER", label: "Menonton hingga habis" },
      { key: "ORGANIC VIDEO ENGAGEMENT", label: "Berinteraksi (suka, komen, kongsi)" },
    ],
    days: [7, 14, 30],
  },
  {
    key: "ENGAGEMENT", label: "Interaksi iklan", hint: "Orang yang melihat, menonton atau klik iklan akaun ini (semua ad group)",
    events: [
      { key: "PLAY 6S", label: "Menonton iklan 6 saat" },
      { key: "PLAY OVER", label: "Menonton iklan hingga habis" },
      { key: "CLICK", label: "Klik iklan" },
      { key: "PLAY 2S", label: "Menonton iklan 2 saat" },
      { key: "IMPRESSION", label: "Melihat iklan" },
    ],
    days: [7, 14, 30, 60, 90, 180],
  },
  {
    key: "LEAD_GENERATION", label: "Pengisi Instant Form", hint: "Orang yang menghantar Instant Form akaun ini — TikTok simpan datanya, kita tidak membacanya",
    events: [{ key: "LEAD GENERATION FORM SUBMISSION", label: "Menghantar borang" }],
    days: [7, 14, 30, 60, 90, 180],
  },
];
const TYPE = Object.fromEntries(AUD_TYPES.map((t) => [t.key, t])) as Record<AudType, (typeof AUD_TYPES)[number]>;
export const LAL_SIZES = [
  { key: "NARROW", label: "Sempit (paling serupa)" },
  { key: "BALANCED", label: "Seimbang" },
  { key: "BROAD", label: "Luas (capaian terbesar)" },
] as const;
const MALAYSIA = "1733045";
export const LAL_MIN_SEED = 1000;
const ID_RX = /^\d{5,25}$/;
const NAME_MAX = 128;

export type AudRow = {
  id: string; name: string; type: string; size: number | null; valid: boolean | null; expired: boolean;
  created: string | null; expires: string | null; owner: boolean;
};
export type AudSource = { id: string; label: string; when: string | null };
type Ctx = { demo: boolean; token: string | null; adv: string; name: string; currency: string; stores: string[] };

async function token(bid: number): Promise<{ demo: boolean; token: string | null }> {
  const conn = await getConn(bid);
  if (conn?.demo) return { demo: true, token: null };
  if (!conn?.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok) throw new Error(conn?.access_token_enc ? NO_SCOPE : NO_CONN);
  return { demo: false, token: decryptToken(conn.access_token_enc) };
}

/** The brand's own ad account, with its matched shops (for shop audiences). Null = not this brand's. */
export async function audContext(bid: number, adv: string): Promise<Ctx | null> {
  if (!ID_RX.test(adv) && !/^DEMO-\d+$/.test(adv)) return null;
  const t = await token(bid);
  const acc = (await smartAccounts(bid, t.demo)).find((a) => a.advertiser_id === adv);
  if (!acc) return null;
  const stores = (await db
    .prepare(`SELECT DISTINCT store_id FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? AND store_id IS NOT NULL AND store_id <> '' AND (selected OR ttam_linked)`)
    .all<{ store_id: string }>(bid, adv)).map((r) => r.store_id).filter((s) => ID_RX.test(s));
  return { ...t, adv, name: acc.advertiser_name, currency: acc.currency, stores };
}

const demoRows = (): AudRow[] => [
  { id: "900000000000000001", name: "Pembeli kedai 180 hari", type: "TIKTOK_SHOP", size: 48_000, valid: true, expired: false, created: "2026-11-02 10:12", expires: null, owner: true },
  { id: "900000000000000002", name: "Penonton LIVE 30 hari", type: "ENGAGEMENT_LIVE_VIDEO", size: 126_000, valid: true, expired: false, created: "2026-12-01 21:40", expires: null, owner: true },
  { id: "900000000000000003", name: "Lookalike pembeli (Seimbang)", type: "LOOKALIKE", size: 2_400_000, valid: true, expired: false, created: "2026-12-05 09:03", expires: null, owner: true },
];

const listOf = (d: any): any[] => (Array.isArray(d?.list) ? d.list : []);
/** The named list, else the first array in TikTok's answer (identity LIVE / video lists differ by version). */
const arrOf = (d: any, ...keys: string[]): any[] => {
  for (const k of keys) if (Array.isArray(d?.[k])) return d[k];
  const any = d && typeof d === "object" ? Object.values(d).find((v) => Array.isArray(v)) : null;
  return Array.isArray(any) ? any : [];
};
const when = (v: unknown, len: number) => {
  const n = Number(v);
  if (Number.isFinite(n) && n > 1e9) return new Date((n > 1e12 ? n : n * 1000) + 8 * 3600_000).toISOString().replace("T", " ").slice(0, len);
  return v ? String(v).slice(0, len) : null;
};
/** TikTok video / LIVE ids carry their creation time in the top 32 bits (unix seconds) — used when the list has no date field. */
const idTime = (id: string): number | null => {
  try { const t = Number(BigInt(id) >> BigInt(32)); return t > 1.4e9 && t < 2.2e9 ? t : null; } catch { return null; }
};
/** First non-empty value whose key matches (field names on the identity lists vary by version). */
const pick = (x: any, rx: RegExp): unknown => {
  for (const [k, v] of Object.entries(x && typeof x === "object" ? x : {})) if (rx.test(k) && v != null && v !== "" && typeof v !== "object") return v;
  return undefined;
};
const sizeOf = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

/** Every audience of the account (owned and shared), newest first, ≤300. */
export async function listAudiences(bid: number, c: Ctx): Promise<AudRow[]> {
  if (c.demo || !c.token) return demoRows();
  const out: AudRow[] = [];
  await withTtContext(bid, "ui", 25_000, async () => {
    for (let page = 1; page <= 3; page++) {
      const d = await ttFetch("/dmp/custom_audience/list/", { token: c.token!, bigIntSafe: true, query: { advertiser_id: c.adv, page, page_size: 100 } });
      for (const a of listOf(d)) {
        const id = str(a?.audience_id);
        if (!id) continue;
        out.push({
          id, name: str(a.name) || id, type: str(a.audience_type ?? a.type) || "—", size: sizeOf(a.cover_num),
          valid: a.is_valid == null ? null : a.is_valid === true, expired: a.is_expired === true,
          created: a.create_time ? str(a.create_time).slice(0, 16) : null, expires: a.expired_time ? str(a.expired_time).slice(0, 10) : null,
          owner: a.is_creator !== false,
        });
      }
      if (Number(d?.page_info?.total_page ?? 1) <= page) break;
    }
  });
  return out.sort((a, b) => String(b.created ?? "").localeCompare(String(a.created ?? "")));
}

/** TikTok accounts (identities) this ad account can build LIVE / video audiences from. */
export async function audIdentities(bid: number, c: Ctx): Promise<WizIdentity[]> {
  const w = await wizardContext(bid, c.adv);
  return (w?.identities ?? []).filter((i) => i.identity_type === "TT_USER" || i.identity_type === "BC_AUTH_TT");
}

/** The LIVEs (≤20 newest) or videos (≤20 newest) of one identity, for picking ≤10 sources. */
export async function audSources(bid: number, c: Ctx, kind: "live" | "video", ident: WizIdentity): Promise<AudSource[]> {
  if (c.demo || !c.token) {
    return Array.from({ length: 5 }, (_, i) => ({ id: `76${kind === "live" ? 1 : 2}000000000000000${i}`, label: kind === "live" ? `LIVE #${i + 1}` : `Video #${i + 1}`, when: `2026-12-${String(20 + i).padStart(2, "0")}` }));
  }
  const q = { advertiser_id: c.adv, identity_id: ident.identity_id, identity_type: ident.identity_type,
    ...(ident.identity_type === "BC_AUTH_TT" && ident.bc_id ? { identity_authorized_bc_id: ident.bc_id } : {}) };
  return withTtContext(bid, "ui", 20_000, async () => {
    if (kind === "live") {
      const d = await ttFetch("/identity/live/get/", { token: c.token!, bigIntSafe: true, query: { ...q, cursor: 0 } });
      return arrOf(d, "live_videos", "live_list", "lives", "list").slice(0, 20).map((x: any) => {
        const id = str(x?.live_id ?? x?.live_video_id ?? x?.room_id ?? x?.item_id ?? x?.id);
        const at = when(x?.live_start_time ?? x?.start_time ?? x?.create_time ?? pick(x, /start.*time|create.*time|_time$/i) ?? idTime(id), 16);
        const title = str(x?.live_name ?? x?.live_title ?? x?.title ?? x?.text ?? pick(x, /title|desc|name/i) ?? "").trim().slice(0, 80);
        return { id, label: title || (at ? `LIVE ${at}` : `LIVE ${id}`), when: at };
      }).filter((x) => ID_RX.test(x.id));
    }
    // Public posts only (an organic-video audience counts views of the account's own videos, not ads-only ones).
    const d = await ttFetch("/identity/video/get/", { token: c.token!, bigIntSafe: true, query: { ...q, count: 20, item_type: "VIDEO", exclude_adsonly: true } });
    return arrOf(d, "video_list", "videos", "list").slice(0, 20).map((x: any) => ({
      id: str(x?.item_id ?? x?.video_id), label: (str(x?.text ?? x?.title).trim() || `Video ${str(x?.item_id)}`).slice(0, 80),
      when: when(x?.item_info?.create_time ?? x?.create_time ?? idTime(str(x?.item_id ?? x?.video_id)), 10),
    })).filter((x) => ID_RX.test(x.id));
  });
}

export type AudPlan = {
  path: string; body: Record<string, unknown>; action: "create" | "lookalike" | "delete";
  objectId: string | null; objectName: string; before: unknown; after: unknown; warnings: string[];
};

function cleanName(v: unknown): string {
  const n = String(v ?? "").trim();
  if (!n) throw new Error("Nama audiens diperlukan.");
  if (n.length > NAME_MAX) throw new Error("Nama audiens terlalu panjang (maksimum 128 aksara).");
  if (EMOJI.test(n)) throw new Error("Nama audiens tidak boleh mengandungi emoji.");
  return n;
}

/** A rule audience from the form (type, event, days, sources). Identity + sources are re-checked on the server. */
export async function planRuleAudience(bid: number, c: Ctx, v: any): Promise<AudPlan> {
  const name = cleanName(v?.name);
  const type = String(v?.type ?? "") as AudType;
  const spec = TYPE[type];
  if (!spec) throw new Error("Jenis audiens tidak sah.");
  if (spec.closed) throw new Error(spec.closed);
  const event = String(v?.event ?? "");
  const ev = spec.events.find((e) => e.key === event);
  if (!ev) throw new Error("Pilih tindakan untuk audiens ini.");
  const days = Number(v?.days);
  if (!spec.days.includes(days)) throw new Error("Tempoh ini tidak dibenarkan untuk jenis audiens ini.");
  const warnings = ["Audiens baharu mengambil masa sehingga 48 jam untuk diisi oleh TikTok sebelum boleh digunakan dalam ad group."];
  const rule: Record<string, unknown> = { retention_days: days, filter_set: { operator: "OR", filters: [{ field: "EVENT", operator: "EQ", value: event }] } };
  const body: Record<string, unknown> = { advertiser_id: c.adv, custom_audience_name: name, audience_type: type, is_auto_refresh: true };
  const after: Record<string, unknown> = { name, type: spec.label, event: ev.label, days };
  if (type === "TIKTOK_SHOP") {
    if (!c.stores.length) throw new Error("Akaun iklan ini tiada kedai TikTok Shop yang dipadankan — sambung TikTok Shop di tab Sambungan.");
    rule.event_source_ids = c.stores;
    after.shops = c.stores.length;
  } else if (type === "ENGAGEMENT_LIVE_VIDEO" || type === "ENGAGEMENT_ORGANIC_VIDEO") {
    const idents = await audIdentities(bid, c);
    const ident = idents.find((i) => i.identity_id === String(v?.identity_id ?? "") && i.identity_type === String(v?.identity_type ?? ""));
    if (!ident) throw new Error("Pilih akaun TikTok (identiti) yang ada dalam akaun iklan ini.");
    const ids = [...new Set<string>((Array.isArray(v?.sources) ? v.sources : []).map((x: unknown) => String(x)))].filter((x) => ID_RX.test(x));
    if (!ids.length) throw new Error(type === "ENGAGEMENT_LIVE_VIDEO" ? "Pilih sekurang-kurangnya satu LIVE." : "Pilih sekurang-kurangnya satu video.");
    if (ids.length > 10) throw new Error("Maksimum 10 LIVE atau video dalam satu audiens.");
    const allowed = new Set((await audSources(bid, c, type === "ENGAGEMENT_LIVE_VIDEO" ? "live" : "video", ident)).map((s) => s.id));
    if (!c.demo && ids.some((x) => !allowed.has(x))) throw new Error("LIVE atau video yang dipilih tidak dijumpai untuk akaun TikTok ini — muat semula senarai.");
    rule.event_source_ids = ids;
    body.identity_id = ident.identity_id;
    body.identity_type = ident.identity_type;
    if (ident.identity_type === "BC_AUTH_TT" && ident.bc_id) body.identity_authorized_bc_id = ident.bc_id;
    after.identity = ident.username ? `@${ident.username}` : ident.name;
    after.sources = ids.length;
  }
  // ENGAGEMENT: no ids = every ad group of the account. LEAD_GENERATION: TikTok refuses ids.
  body.rule_spec = { inclusion_rule_set: { operator: "OR", rules: [rule] } };
  return { path: "/dmp/custom_audience/rule/create/", body, action: "create", objectId: null, objectName: name, before: null, after, warnings };
}

/** A lookalike of one of the account's audiences (Malaysia, TikTok placement, all phones). */
export async function planLookalike(bid: number, c: Ctx, v: any, rows: AudRow[]): Promise<AudPlan> {
  const name = cleanName(v?.name);
  const src = rows.find((r) => r.id === String(v?.source_id ?? ""));
  if (!src) throw new Error("Pilih audiens sumber daripada akaun iklan ini.");
  if (/lookalike/i.test(src.type)) throw new Error("Audiens lookalike tidak boleh dijadikan sumber lookalike lain.");
  if (src.expired) throw new Error("Audiens sumber sudah tamat tempoh.");
  const size = LAL_SIZES.find((s) => s.key === String(v?.size ?? ""));
  if (!size) throw new Error("Pilih saiz lookalike.");
  const include = v?.include_source === true;
  // TikTok refuses a seed under 1,000 people (40002 "Seed audience size needs to be at least 1000", AITHI 28 Dec 2026).
  if (src.size != null && src.size < LAL_MIN_SEED) throw new Error("Audiens sumber perlu sekurang-kurangnya 1,000 orang untuk lookalike.");
  const warnings = ["Lookalike mengambil masa sehingga 48 jam untuk diproses."];
  if (src.size == null || src.valid === false) warnings.push("Saiz audiens sumber belum diketahui (masih diisi oleh TikTok) — TikTok menolak lookalike jika sumber kurang daripada 1,000 orang.");
  return {
    path: "/dmp/custom_audience/lookalike/create/", action: "lookalike", objectId: src.id, objectName: name, before: null,
    after: { name, source: src.name, size: size.label, include_source: include, location: "Malaysia" }, warnings,
    body: {
      advertiser_id: c.adv, custom_audience_name: name,
      lookalike_spec: { source_audience_id: src.id, include_source: include, mobile_os: "ALL", placements: ["TikTok"], location_ids: [MALAYSIA], audience_size: size.key },
    },
  };
}

/** Delete one audience the account owns; the person types its name to confirm. */
export function planDeleteAudience(c: Ctx, v: any, rows: AudRow[]): AudPlan {
  const a = rows.find((r) => r.id === String(v?.id ?? ""));
  if (!a) throw new Error("Audiens tidak dijumpai dalam akaun iklan ini.");
  if (!a.owner) throw new Error("Audiens ini dikongsi daripada akaun lain — padam di akaun asalnya.");
  if (String(v?.confirm_name ?? "").trim() !== a.name) throw new Error("Taip nama audiens dengan tepat untuk mengesahkan padam.");
  return {
    path: "/dmp/custom_audience/delete/", action: "delete", objectId: a.id, objectName: a.name,
    before: { name: a.name, size: a.size }, after: { deleted: true },
    warnings: ["Ad group yang menggunakan audiens ini akan kehilangannya. Padam tidak boleh dibatalkan."],
    body: { advertiser_id: c.adv, custom_audience_ids: [a.id] },
  };
}

/** Live only: re-read after a write (the new audience's id comes in TikTok's answer). */
export async function verifyAudience(tok: string, adv: string, plan: AudPlan, data: any): Promise<unknown> {
  const id = plan.action === "delete" ? plan.objectId : str(data?.custom_audience_id ?? data?.audience_id ?? "");
  if (!id) return { found: false };
  const d = await ttFetch("/dmp/custom_audience/list/", { token: tok, bigIntSafe: true, query: { advertiser_id: adv, custom_audience_ids: [id], page: 1, page_size: 1 } });
  const a = listOf(d)[0];
  if (!a) return { audience_id: id, found: false };
  return { audience_id: id, found: true, name: str(a.name), type: str(a.audience_type ?? a.type), is_valid: a.is_valid ?? null, is_expired: a.is_expired ?? null };
}

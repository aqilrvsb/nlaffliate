import db from "@/lib/db";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { type Actor } from "@/lib/adsWrite";
import { NO_SCOPE, cacheGet, cachePut, getConn, smartAccounts, str } from "@/lib/adsSmart";
import { httpsOrNull } from "@/lib/adsSmartCreative";
import { storageAdmin } from "@/lib/storage";
import { VIDEO_BUCKET } from "@/lib/adsVideos";
import { bcAccounts, bcList, bcPixels, type BcPixel } from "@/lib/adsBc";
import {
  cleanWiz, isCbo, planWizard, wizardContext, wizardLookup, type WizContext, type WizPending, type WizPixel, type WizPlan, type WizRegion,
} from "@/lib/adsWizard";
import { LIMITS, NAME_MAX, OBJ, creativeKeys, goalOptions, pixelEvents, shareItems, type IdentityMode, type WizValue, type WizVideo } from "@/lib/adsWizardSpec";

/**
 * Batch Create (key ads-batch) — the Create Ad wizard copied into one or more ad accounts.
 *   Steps 1–4 are Create Ad's; step 5 picks the accounts (the first is the primary; same currency only) and
 *   1–10 copies per account; step 6 confirms. One task: each account's asset copies first, then its copies one
 *   by one (campaign → ad group → (CTA) → (covers) → ads → (start)). A failed copy stops only that copy.
 * Cross-account: identities / pixels / Instant Pages / apps / audiences are matched by name (TikTok account by
 * @username) — anything not found is flagged "Pilih" (or the account removed). Videos and carousel images have
 * per-account IDs: a copy already made (ads_asset_copies) or the same Pustaka Video already pushed is reused,
 * otherwise the task re-uploads it by URL into that account before the copies that use it.
 * Copies get "-1", "-2", … on the campaign, ad group and ad names. "Distribute videos evenly" splits the posts /
 * videos of an account across its copies (true) or across every copy of every account ("all").
 * Per copy (ov.copy[i]) a person can change the campaign name, budget, bid, conversion event, landing URL and
 * which creatives it gets; per account, the custom audiences. planWizard checks every copy against its account.
 * WP-07 (no "BC detour"): when an account lacks the main account's pixel, custom audiences or custom identity, the
 * task can link the pixel through a Business Center that holds it (/bc/pixel/link/update/, the pixel keeps its ID),
 * share the audiences (/dmp/custom_audience/share/, same BC, they keep their IDs) or recreate the identity (avatar +
 * /identity/create/, placeholder IDCOPY_<id>) — each a step before that account's copies, through runWrite.
 */

export const BATCH_LIMITS = { accounts: 10, copies: 10, total: 100, items: 1000 } as const;

/** One copy's changes; anything left out keeps the form's value. items = creativeKeys() keys. */
export type BatchCopyOv = { name?: string; budget?: number; bid_price?: number; event?: string; landing_url?: string; items?: string[] };
export type BatchOv = {
  identity_id?: string; pixel_id?: string; page_id?: string; app_id?: string; drop_aud?: boolean; drop_loc?: boolean;
  /** Custom audiences picked for this account (its own IDs) — replaces the by-name match. */
  aud_include?: string[]; aud_exclude?: string[];
  /** ov.copy[i] = copy i of this account. */
  copy?: BatchCopyOv[];
  /** The form's TikTok posts can't be advertised here: this account's own identity and videos instead (WP-06b). */
  alt?: BatchAlt;
  /** WP-07: link the main account's pixel to this account through this Business Center (copies use the same pixel). */
  pixel_bc?: string;
  /** WP-07: share the main account's custom audiences this account lacks (same Business Center; they keep their IDs). */
  share_aud?: boolean;
  /** WP-07: recreate the main account's custom identity in this account (same display name and avatar). */
  make_identity?: boolean;
};
/** A Business Center that holds the main account's pixel and this account (WP-07: the task can link the pixel). */
export type PixelLink = { bc_id: string; name: string; code: string };
export type BatchAlt = { identity_id: string; identity_type: IdentityMode; videos: WizVideo[] };
/** Identities in an account that can carry its own videos (the Spark fallback's choices). */
export type AltIdent = { id: string; name: string; type: IdentityMode };
export type BatchDistribute = boolean | "all";
export type BatchAccountIn = { advertiser_id: string; copies: number; ov: BatchOv };
type Status = "ok" | "select" | "missing";
type Opt = { id: string; name: string };
export type BatchMatch = {
  advertiser_id: string; name: string; currency: string; primary: boolean;
  /** The account can't take a copy at all (other currency, unreadable). */
  error: string | null;
  /** make = the main account's custom identity, which the task can recreate here (WP-07). */
  identity: { status: Status; id: string | null; options: Opt[]; note: string | null; alt: AltIdent[]; make: MakeIdent | null };
  /** link = Business Centers that can link the main account's pixel (name) to this account (WP-07). */
  pixel: { status: Status; id: string | null; options: Opt[]; event_ok: boolean; events: string[]; link: PixelLink[]; name: string | null } | null;
  page: { status: Status; id: string | null; options: Opt[] } | null;
  app: { status: Status; id: string | null; options: Opt[] } | null;
  /** share = the missing ones can be shared from the main account (both in one Business Center, WP-07). */
  audiences: { missing: Opt[]; options: Opt[]; share: boolean };
  locations: { unsupported: Opt[] };
  videos: { src: string; name: string; target: string | null }[];
  images: { src: string; target: string | null }[];
};
export type MakeIdent = { id: string; name: string; avatar: string | null };
/**
 * One step the task runs in an account before its copies (config.assets[i]): a video / image copied in (lib = the
 * Pustaka Video row it came from), or (WP-07) the main account's pixel linked (src = pixel ID, bc_id + code), its
 * custom audiences shared (ids, ≤ 10 per step) or its custom identity recreated (src = identity ID, avatar).
 */
export type BatchAsset = {
  adv: string; adv_name: string; kind: "video" | "image" | "pixel" | "audience" | "identity"; src: string; src_adv: string;
  lib: number | null; name: string; cover?: boolean;
  bc_id?: string; bc_name?: string; code?: string; ids?: string[]; avatar?: string | null;
};
export type BatchCopy = { adv: string; adv_name: string; copy: number; of: number; value: WizValue };

const VPH = "VCOPY_";
const IPH = "ICOPY_";
const DPH = "IDCOPY_";
const lc = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

async function token(bid: number): Promise<string> {
  const conn = await getConn(bid);
  if (!conn?.access_token_enc) throw new Error(NO_SCOPE);
  return decryptToken(conn.access_token_enc);
}

/** Copies this task (or an earlier one) already made into `adv`: source ID → target ID (live copies only). */
export async function knownCopies(bid: number, kind: "video" | "image", srcAdv: string, ids: string[], adv: string): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await db
    .prepare(
      `SELECT DISTINCT ON (source_id) source_id, target_id FROM ads_asset_copies
        WHERE brand_user_id = ? AND kind = ? AND source_advertiser_id = ? AND advertiser_id = ? AND source_id = ANY(?::text[])
        ORDER BY source_id, id DESC`
    )
    .all<{ source_id: string; target_id: string }>(bid, kind, srcAdv, adv, ids);
  return new Map(rows.map((r) => [r.source_id, r.target_id]));
}

/** Source videos that came from Pustaka Video: their library row, and its TikTok ID in `adv` if already pushed there. */
export async function libraryTargets(bid: number, srcAdv: string, ids: string[], adv: string): Promise<Map<string, { lib: number; target: string | null }>> {
  if (!ids.length) return new Map();
  const rows = await db
    .prepare(
      `SELECT DISTINCT ON (p.tiktok_video_id) p.tiktok_video_id AS src, p.video_id::int AS lib,
              (SELECT q.tiktok_video_id FROM ads_video_pushes q
                WHERE q.brand_user_id = p.brand_user_id AND q.video_id = p.video_id AND q.advertiser_id = ? AND q.tiktok_video_id IS NOT NULL
                ORDER BY q.id DESC LIMIT 1) AS target
         FROM ads_video_pushes p JOIN ads_videos v ON v.id = p.video_id
        WHERE p.brand_user_id = ? AND p.advertiser_id = ? AND p.tiktok_video_id = ANY(?::text[]) AND v.status = 'ready'
        ORDER BY p.tiktok_video_id, p.id DESC`
    )
    .all<{ src: string; lib: number; target: string | null }>(adv, bid, srcAdv, ids);
  return new Map(rows.map((r) => [r.src, { lib: Number(r.lib), target: r.target }]));
}

const objectiveType = (v: WizValue) => String(OBJ[v.objective][v.ad_type === "SMART_PLUS" ? "smart" : "manual"]?.objective_type ?? "TRAFFIC");

async function regionIds(bid: number, adv: string, v: WizValue): Promise<WizRegion[]> {
  const d = await wizardLookup(bid, adv, "regions", { objective: objectiveType(v) });
  return (d?.regions ?? []) as WizRegion[];
}

/* ── Business Centers (WP-07): who can link a pixel / share audiences ── */

type BcShare = { bc_id: string; name: string; admin: boolean; accounts: string[] };
const BC_TTL_MIN = 15;

/** The brand's Business Centers and their ad accounts (cached 15 min). Unreadable (no BC access) = none — nothing offered. */
async function bcShares(bid: number): Promise<BcShare[]> {
  const hit = await cacheGet<BcShare[]>(bid, "bc:share", BC_TTL_MIN);
  if (hit) return hit;
  try {
    const out: BcShare[] = [];
    for (const b of (await bcList(bid)).bcs.slice(0, 10)) {
      const accs = await bcAccounts(bid, b.bc_id).catch(() => null);
      if (accs) out.push({ bc_id: b.bc_id, name: b.name || b.bc_id, admin: b.role === "ADMIN", accounts: accs.map((a) => a.advertiser_id) });
    }
    await cachePut(bid, "bc:share", out);
    return out;
  } catch {
    return [];
  }
}

/** Business Centers that own this pixel and where the connected user is ADMIN (only an admin can link it; cached 15 min). */
async function pixelBcs(bid: number, shares: BcShare[], px: WizPixel): Promise<PixelLink[]> {
  const out: PixelLink[] = [];
  for (const b of shares.filter((x) => x.admin)) {
    const key = `bc:${b.bc_id}:px`;
    let list = await cacheGet<BcPixel[]>(bid, key, BC_TTL_MIN);
    if (!list) {
      list = await bcPixels(bid, b.bc_id).catch(() => null);
      if (list) await cachePut(bid, key, list);
    }
    const hit = (list ?? []).find((p) => p.ownership !== "shared" && (p.pixel_id === px.pixel_id || (!!px.code && p.code === px.code)));
    const code = hit?.code || px.code;
    if (hit && code) out.push({ bc_id: b.bc_id, name: b.name, code });
  }
  return out;
}

/**
 * Step 5: how the confirmed form fits each picked account. The primary account is the form itself.
 * Reads each account's context once (cached 15 min) and its region list (cached 24 h).
 */
export async function matchAccounts(bid: number, raw: any, picked: string[]): Promise<{ primary: string; accounts: BatchMatch[] }> {
  const v = cleanWiz(raw);
  const primary = v.advertiser_id;
  const conn = await getConn(bid);
  if (!conn) throw new Error("Sambung akaun iklan TikTok dahulu di tab Sambungan.");
  const accs = new Map((await smartAccounts(bid, !!conn.demo)).map((a) => [a.advertiser_id, a]));
  const p = accs.get(primary);
  if (!p) throw new Error("Akaun iklan ini bukan milik brand ini.");
  const list = [primary, ...[...new Set(picked.map((x) => str(x).trim()))].filter((x) => x && x !== primary)];
  if (list.length > BATCH_LIMITS.accounts) throw new Error(`Maksimum ${BATCH_LIMITS.accounts} akaun iklan.`);
  if (list.some((a) => !accs.has(a))) throw new Error("Akaun iklan ini bukan milik brand ini.");

  const pctx = await wizardContext(bid, primary);
  if (!pctx) throw new Error("Akaun iklan utama tidak dapat dibaca.");
  const k = v.creative, g = v.adgroup;
  const pIdent = pctx.identities.find((i) => i.identity_id === k.identity_id && i.identity_type === k.identity_mode) ?? null;
  const goal = goalOptions(v.objective, g.landing, v.ad_type).find((x) => x.goal === g.goal);
  const pPixel = pctx.pixels.find((x) => x.pixel_id === g.pixel_id) ?? null;
  const pageKind = g.landing === "INSTANT_PAGE" ? "INSTANT_PAGE" : g.landing === "INSTANT_FORM" ? "INSTANT_FORM" : null;
  const pPage = pageKind ? pctx.pages.find((x) => x.page_id === k.page_id) ?? null : null;
  const pApp = v.objective === "APP" ? pctx.apps.find((x) => x.app_id === g.app_id) ?? null : null;
  const audName = new Map(pctx.audiences.map((a) => [a.id, a.name]));
  const regionName = new Map((await regionIds(bid, primary, v).catch(() => [] as WizRegion[])).map((r) => [r.id, r.name]));
  const srcVideos = k.videos.map((x) => x.video_id);
  const srcImages = [...new Set(k.carousels.flatMap((c) => c.images.map((i) => i.image_id)))];
  // WP-07: Business Centers are read only when an account lacks the pixel or an audience (once per call, cached 15 min).
  let shares: BcShare[] | null = null;
  let links: PixelLink[] | null = null;
  const getShares = async () => (shares ??= await bcShares(bid));
  const linksFor = async (adv: string): Promise<PixelLink[]> => {
    if (!pPixel) return [];
    const sh = await getShares();
    links ??= await pixelBcs(bid, sh, pPixel);
    return links.filter((l) => sh.find((s) => s.bc_id === l.bc_id)?.accounts.includes(adv));
  };
  const make: MakeIdent | null = k.identity_mode === "CUSTOMIZED_USER" && pIdent ? { id: pIdent.identity_id, name: pIdent.name, avatar: pIdent.avatar } : null;

  const out: BatchMatch[] = [];
  for (const adv of list) {
    const a = accs.get(adv)!;
    const isPrimary = adv === primary;
    const m: BatchMatch = {
      advertiser_id: adv, name: a.advertiser_name || adv, currency: a.currency || "MYR", primary: isPrimary, error: null,
      identity: { status: "ok", id: k.identity_id, options: [], note: null, alt: [], make: null }, pixel: null, page: null, app: null,
      audiences: { missing: [], options: [], share: false }, locations: { unsupported: [] },
      videos: k.videos.map((x) => ({ src: x.video_id, name: x.name, target: isPrimary ? x.video_id : null })),
      images: srcImages.map((id) => ({ src: id, target: isPrimary ? id : null })),
    };
    out.push(m);
    if (isPrimary) {
      if (goal?.pixel) m.pixel = { status: "ok", id: g.pixel_id, options: [], event_ok: !pPixel || pixelEvents(pPixel.events).includes(g.event), events: pPixel?.events ?? [], link: [], name: pPixel?.name ?? null };
      m.audiences.options = pctx.audiences.map((x) => ({ id: x.id, name: x.name }));
      if (pageKind) m.page = { status: "ok", id: k.page_id, options: [] };
      if (v.objective === "APP") m.app = { status: "ok", id: g.app_id, options: [] };
      continue;
    }
    if ((a.currency || "MYR") !== (p.currency || "MYR")) { m.error = `Mata wang ${a.currency} — hanya akaun ${p.currency || "MYR"} boleh ditambah.`; continue; }
    let ctx: WizContext | null = null;
    try { ctx = await wizardContext(bid, adv); } catch (e: any) { m.error = String(e?.message || e).slice(0, 200); continue; }
    if (!ctx) { m.error = "Akaun iklan ini tidak dapat dibaca."; continue; }
    if (ctx.errors.length && !ctx.identities.length) { m.error = ctx.errors[0]; continue; }

    // Identity: a TikTok account by @username (its posts are the same posts); a custom identity by name.
    const same = ctx.identities.filter((i) => i.identity_type === k.identity_mode);
    const hit = k.identity_mode === "CUSTOMIZED_USER"
      ? same.find((i) => pIdent && lc(i.name) === lc(pIdent.name))
      : same.find((i) => pIdent?.username && lc(i.username) === lc(pIdent.username)) ?? same.find((i) => pIdent && !pIdent.username && lc(i.name) === lc(pIdent.name));
    const postsTied = (k.identity_mode === "TT_USER" || k.identity_mode === "BC_AUTH_TT") ? k.posts.length > 0 : k.identity_mode === "AUTH_CODE";
    // Posts can't follow → offer this account's own identities that can carry videos ("pilih video untuk akaun ini").
    const alt: AltIdent[] = postsTied
      ? ctx.identities.filter((i) => altModes(k.mode).includes(i.identity_type) && i.can_push)
        .map((i) => ({ id: i.identity_id, name: i.username ? `${i.name} (@${i.username})` : i.name, type: i.identity_type }))
      : [];
    // A custom identity not here by name can be recreated (WP-07); TikTok accounts and Spark codes can't.
    const mk = hit ? null : make;
    m.identity = hit
      ? { status: "ok", id: hit.identity_id, options: [], note: null, alt: [], make: null }
      : postsTied
        ? { status: "missing", id: null, options: [], note: identityMissing(k.identity_mode, pIdent?.username ?? pIdent?.name ?? null), alt, make: null }
        : same.length
          ? { status: "select", id: null, options: same.map((i) => ({ id: i.identity_id, name: i.username ? `${i.name} (@${i.username})` : i.name })), note: null, alt: [], make: mk }
          : { status: "missing", id: null, options: [], note: "Tiada identiti jenis ini dalam akaun iklan ini.", alt: [], make: mk };

    if (goal?.pixel) {
      const px = ctx.pixels.find((x) => pPixel && lc(x.name) === lc(pPixel.name));
      const opts = ctx.pixels.map((x) => ({ id: x.pixel_id, name: x.name }));
      m.pixel = px
        ? { status: "ok", id: px.pixel_id, options: opts, event_ok: pixelEvents(px.events).includes(g.event), events: px.events, link: [], name: pPixel?.name ?? null }
        : {
            status: opts.length ? "select" : "missing", id: null, options: opts, event_ok: true, events: [],
            link: await linksFor(adv).catch(() => []), name: pPixel?.name ?? null,
          };
    }
    if (pageKind) {
      const pages = ctx.pages.filter((x) => x.kind === pageKind);
      const hitPage = pages.find((x) => pPage && lc(x.name) === lc(pPage.name));
      const opts = pages.map((x) => ({ id: x.page_id, name: x.name }));
      m.page = hitPage ? { status: "ok", id: hitPage.page_id, options: opts } : { status: opts.length ? "select" : "missing", id: null, options: opts };
    }
    if (v.objective === "APP") {
      const hitApp = ctx.apps.find((x) => x.app_id === g.app_id) ?? ctx.apps.find((x) => pApp && lc(x.name) === lc(pApp.name) && x.platform === pApp.platform);
      const opts = ctx.apps.map((x) => ({ id: x.app_id, name: `${x.name} (${x.platform})` }));
      m.app = hitApp ? { status: "ok", id: hitApp.app_id, options: opts } : { status: opts.length ? "select" : "missing", id: null, options: opts };
    }
    m.audiences.options = ctx.audiences.map((x) => ({ id: x.id, name: x.name }));
    const tAud = new Map(ctx.audiences.map((x) => [lc(x.name), x.id]));
    m.audiences.missing = [...new Set([...g.aud_include, ...g.aud_exclude])]
      .filter((id) => !tAud.has(lc(audName.get(id) ?? id))).map((id) => ({ id, name: audName.get(id) ?? id }));
    // TikTok shares custom audiences only between ad accounts of one Business Center.
    if (m.audiences.missing.length)
      m.audiences.share = (await getShares().catch(() => [] as BcShare[])).some((s) => s.accounts.includes(primary) && s.accounts.includes(adv));
    try {
      const have = new Set((await regionIds(bid, adv, v)).map((r) => r.id));
      if (have.size) m.locations.unsupported = g.locations.filter((id) => !have.has(id)).map((id) => ({ id, name: regionName.get(id) ?? id }));
    } catch { /* region list unreadable: TikTok checks the locations when the ad group is made */ }

    const copied = await knownCopies(bid, "video", primary, srcVideos, adv);
    const lib = await libraryTargets(bid, primary, srcVideos, adv);
    for (const x of m.videos) x.target = copied.get(x.src) ?? lib.get(x.src)?.target ?? null;
    const imgs = await knownCopies(bid, "image", primary, srcImages, adv);
    for (const x of m.images) x.target = imgs.get(x.src) ?? null;
  }
  return { primary, accounts: out };
}

/** Identity types a copy can use with its own videos (cleanWiz allows these per creative mode; Spark codes carry no videos). */
const altModes = (mode: WizValue["creative"]["mode"]): IdentityMode[] => (mode === "ACO" ? ["CUSTOMIZED_USER", "TT_USER"] : ["BC_AUTH_TT", "TT_USER"]);

function identityMissing(mode: IdentityMode, who: string | null): string {
  if (mode === "AUTH_CODE") return `Siaran Spark (kod kebenaran) ${who ? `@${who} ` : ""}belum dibenarkan dalam akaun iklan ini — buang akaun ini atau masukkan kod kebenaran di TikTok Ads Manager dahulu.`;
  return `Akaun TikTok ${who ? `@${who} ` : ""}tidak dipautkan dalam akaun iklan ini — siaran TikTok yang dipilih hanya boleh diiklankan oleh akaun itu. Buang akaun ini atau pautkan akaun TikTok itu dahulu.`;
}

const suffixed = (name: string, n: number | null) => {
  if (n == null || !name) return name;
  const tail = `-${n}`;
  return `${name.slice(0, NAME_MAX - tail.length)}${tail}`;
};
const shiftRid = (rid: string, g: number) => (g === 0 ? rid : (BigInt(rid) + BigInt(g)).toString());

const pos = (x: unknown): number | undefined => {
  const n = Number(x);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : undefined;
};
const ids = (x: unknown): string[] | undefined => (Array.isArray(x) ? [...new Set(x.map((y) => str(y).trim()).filter(Boolean))].slice(0, 100) : undefined);

/** One copy's changes from the page: known fields only, trimmed; planWizard checks the values themselves. */
function cleanCopyOv(x: any): BatchCopyOv {
  const o: BatchCopyOv = {};
  const name = typeof x?.name === "string" ? x.name.trim().replace(/\s+/g, " ") : "";
  if (name) o.name = name.slice(0, NAME_MAX);
  const b = pos(x?.budget);
  if (b != null) o.budget = b;
  const bp = pos(x?.bid_price);
  if (bp != null) o.bid_price = bp;
  if (typeof x?.event === "string" && /^[A-Z][A-Z0-9_]{1,60}$/.test(x.event)) o.event = x.event;
  if (typeof x?.landing_url === "string" && x.landing_url.trim()) o.landing_url = x.landing_url.trim().slice(0, 2000);
  const it = ids(x?.items);
  if (it) o.items = it;
  return o;
}

function cleanOv(x: any, copies: number): BatchOv {
  const o: BatchOv = {};
  if (!x || typeof x !== "object") return o;
  for (const k of ["identity_id", "pixel_id", "page_id", "app_id"] as const) if (typeof x[k] === "string" && x[k]) o[k] = x[k];
  if (x.drop_aud === true) o.drop_aud = true;
  if (x.drop_loc === true) o.drop_loc = true;
  const inc = ids(x.aud_include), exc = ids(x.aud_exclude);
  if (inc || exc) { o.aud_include = inc ?? []; o.aud_exclude = exc ?? []; }
  if (Array.isArray(x.copy)) o.copy = x.copy.slice(0, copies).map(cleanCopyOv);
  if (typeof x.pixel_bc === "string" && /^(\d{5,25}|DEMO-BC-\d+)$/.test(x.pixel_bc)) o.pixel_bc = x.pixel_bc;
  if (x.share_aud === true) o.share_aud = true;
  if (x.make_identity === true) o.make_identity = true;
  const a = x.alt;
  if (a && typeof a === "object" && typeof a.identity_id === "string" && a.identity_id.trim()
    && ["CUSTOMIZED_USER", "TT_USER", "BC_AUTH_TT"].includes(a.identity_type)) {
    const vids: WizVideo[] = (Array.isArray(a.videos) ? a.videos : [])
      .map((y: any) => ({ video_id: str(y?.video_id).trim(), name: str(y?.name).slice(0, 200), poster: httpsOrNull(y?.poster) }))
      .filter((y: WizVideo) => /^[\w.:\/-]{2,200}$/.test(y.video_id));
    o.alt = { identity_id: a.identity_id.trim(), identity_type: a.identity_type, videos: [...new Map(vids.map((y) => [y.video_id, y])).values()].slice(0, LIMITS.videos) };
  }
  return o;
}

/** The fallback this account really uses: only when the form's posts can't follow it, with an offered identity and a video. */
function altFor(m: BatchMatch, ov: BatchOv): BatchAlt | null {
  const a = ov.alt;
  if (m.identity.status !== "missing" || !a) return null;
  if (!m.identity.alt.some((o) => o.id === a.identity_id && o.type === a.identity_type) || !a.videos.length) return null;
  return a;
}
/** The creative keys a copy in this account picks from (the fallback: the form's videos + this account's own videos). */
const keysFor = (v: WizValue, alt: BatchAlt | null) =>
  creativeKeys(alt ? { posts: [], auth_items: [], videos: [...v.creative.videos, ...alt.videos] } : v.creative).map((x) => x.key);

/**
 * Every copy's form, the assets each account needs, and the match (for the page). Throws (with the account's name)
 * on anything still unresolved — the page shows the same checks before it lets the person continue.
 */
export async function buildCopies(bid: number, raw: any, picked: BatchAccountIn[], distribute: BatchDistribute) {
  const v = cleanWiz(raw);
  const byAdv = new Map<string, BatchAccountIn>();
  for (const a of Array.isArray(picked) ? picked : []) {
    const id = str(a?.advertiser_id).trim();
    const copies = Number(a?.copies);
    if (!id) continue;
    if (!Number.isInteger(copies) || copies < 1 || copies > BATCH_LIMITS.copies) throw new Error(`Salinan setiap akaun: 1–${BATCH_LIMITS.copies}.`);
    byAdv.set(id, { advertiser_id: id, copies, ov: cleanOv(a?.ov, copies) });
  }
  if (!byAdv.has(v.advertiser_id)) byAdv.set(v.advertiser_id, { advertiser_id: v.advertiser_id, copies: 1, ov: {} });
  const total = [...byAdv.values()].reduce((n, a) => n + a.copies, 0);
  if (total > BATCH_LIMITS.total) throw new Error(`Maksimum ${BATCH_LIMITS.total} salinan sekali gus.`);
  const { primary, accounts } = await matchAccounts(bid, v, [...byAdv.keys()]);
  const cbo = isCbo(v);
  // "Antara semua salinan" spreads the form's creatives over the copies that use them — not over accounts on their own videos.
  const alts = new Map(accounts.map((m) => [m.advertiser_id, altFor(m, byAdv.get(m.advertiser_id)!.ov)]));
  const shared = accounts.reduce((n, m) => n + (alts.get(m.advertiser_id) ? 0 : byAdv.get(m.advertiser_id)!.copies), 0);

  const copies: BatchCopy[] = [];
  const assets: BatchAsset[] = [];
  let g = 0, gs = 0;
  for (const m of accounts) {
    const want = byAdv.get(m.advertiser_id)!;
    const ov = want.ov;
    const who = m.name;
    const alt = alts.get(m.advertiser_id) ?? null;
    const keys = keysFor(v, alt);
    // Errors are "<account> · <message>" so each part translates on its own (lib/i18n translateText).
    if (m.error) throw new Error(`${who} · ${m.error}`);
    const pickOpt = (f: { status: Status; id: string | null; options: Opt[] } | null, chosen: string | undefined, what: "Pixel" | "Instant Page" | "Instant Form" | "Aplikasi") => {
      if (!f) return null;
      if (f.status === "ok") return chosen && f.options.some((o) => o.id === chosen) ? chosen : f.id;
      if (f.status === "missing") throw new Error(`${who} · ${what} tiada dalam akaun iklan ini — buang akaun ini.`);
      if (!chosen || !f.options.some((o) => o.id === chosen)) throw new Error(`${who} · ${what === "Aplikasi" ? "Pilih aplikasi." : `Pilih ${what}.`}`);
      return chosen;
    };
    // WP-07: what the task links / shares / recreates in this account first (only where offered and still needed).
    const make = ov.make_identity && m.identity.status !== "ok" ? m.identity.make : null;
    const link = m.pixel && m.pixel.status !== "ok" && ov.pixel_bc ? m.pixel.link.find((l) => l.bc_id === ov.pixel_bc) ?? null : null;
    const ownAud = !!(ov.aud_include || ov.aud_exclude);
    const share = !ownAud && !!ov.share_aud && m.audiences.share && m.audiences.missing.length > 0;
    if (m.identity.status === "missing" && !alt && !make) {
      if (m.identity.alt.length) throw new Error(`${who} · ${ov.alt ? "Pilih sekurang-kurangnya satu video untuk akaun ini." : "Siaran TikTok tidak boleh diiklankan dalam akaun ini — pilih identiti dan video untuk akaun ini, atau buang akaun ini."}`);
      throw new Error(`${who} · ${m.identity.note ?? "Identiti tiada dalam akaun iklan ini."}`);
    }
    // A Spark-only form has no ad text (posts use their caption); this account's own videos need it.
    if (alt && !v.creative.texts.length) throw new Error(`${who} · Teks iklan diperlukan untuk video akaun ini — isi Teks Iklan di Kreatif Iklan (langkah 4).`);
    const identityId = make ? `${DPH}${make.id}` : alt ? alt.identity_id : m.identity.status === "ok" ? m.identity.id! : (() => {
      if (!ov.identity_id || !m.identity.options.some((o) => o.id === ov.identity_id)) throw new Error(`${who} · Pilih identiti.`);
      return ov.identity_id;
    })();
    const pixelId = link ? v.adgroup.pixel_id : pickOpt(m.pixel, ov.pixel_id, "Pixel");
    const pageId = pickOpt(m.page, ov.page_id, v.adgroup.landing === "INSTANT_FORM" ? "Instant Form" : "Instant Page");
    const appId = pickOpt(m.app, ov.app_id, "Aplikasi");
    if (m.audiences.missing.length && !ov.drop_aud && !ownAud && !share)
      throw new Error(`${who} · Audiens tiada dalam akaun ini (${m.audiences.missing.map((x) => x.name).join(", ")}) — buang audiens itu untuk akaun ini.`);
    if (m.locations.unsupported.length && !ov.drop_loc)
      throw new Error(`${who} · Lokasi tidak disokong (${m.locations.unsupported.map((x) => x.name).join(", ")}) — buang lokasi itu atau buang akaun ini.`);

    // Per-account form fields (the copies of one account differ only in names, request IDs and shared videos).
    const base: WizValue = JSON.parse(JSON.stringify(v));
    base.advertiser_id = m.advertiser_id;
    if (!m.primary) {
      const ctx = await wizardContext(bid, m.advertiser_id);
      const idMode = alt ? alt.identity_type : v.creative.identity_mode;
      const ident = make ? null : ctx?.identities.find((i) => i.identity_id === identityId && i.identity_type === idMode);
      base.creative.identity_mode = idMode;
      base.creative.identity_id = identityId;
      base.creative.identity_bc_id = ident?.bc_id ?? null;
      base.creative.identity_name = make ? make.name : ident ? ident.username || ident.name : base.creative.identity_name;
      if (pixelId) base.adgroup.pixel_id = pixelId;
      if (pageId) base.creative.page_id = pageId;
      if (appId) {
        base.adgroup.app_id = appId;
        base.adgroup.app_platform = ctx?.apps.find((x) => x.app_id === appId)?.platform ?? base.adgroup.app_platform;
      }
      if (ctx) {
        const pctx = await wizardContext(bid, primary);
        const pName = new Map((pctx?.audiences ?? []).map((x) => [x.id, lc(x.name)]));
        const tId = new Map(ctx.audiences.map((x) => [lc(x.name), x.id]));
        // Shared audiences keep their IDs in the account they are shared with.
        const shared = new Set(share ? m.audiences.missing.map((x) => x.id) : []);
        const mapAud = (ids: string[]) => ids.map((id) => tId.get(pName.get(id) ?? "") ?? (shared.has(id) ? id : undefined)).filter((x): x is string => !!x);
        base.adgroup.aud_include = mapAud(v.adgroup.aud_include);
        base.adgroup.aud_exclude = mapAud(v.adgroup.aud_exclude);
      }
      if (ownAud) {
        base.adgroup.aud_include = ov.aud_include ?? [];
        base.adgroup.aud_exclude = ov.aud_exclude ?? [];
      }
      const bad = new Set(m.locations.unsupported.map((x) => x.id));
      base.adgroup.locations = v.adgroup.locations.filter((id) => !bad.has(id));
      if (!base.adgroup.locations.length) throw new Error(`${who} · Tiada lokasi yang disokong — buang akaun ini.`);
      const vt = new Map(m.videos.map((x) => [x.src, x.target]));
      base.creative.videos = v.creative.videos.map((x) => ({ ...x, video_id: vt.get(x.video_id) ?? `${VPH}${x.video_id}` }));
      if (alt) {
        // The posts / Spark items stay with the main account; this account's own videos are already in it (no copy step).
        base.creative.posts = [];
        base.creative.auth_items = [];
        base.creative.also_post = false;
        base.creative.videos = [...base.creative.videos, ...alt.videos];
      }
      const it = new Map(m.images.map((x) => [x.src, x.target]));
      base.creative.carousels = v.creative.carousels.map((c) => ({ ...c, images: c.images.map((i) => ({ ...i, image_id: it.get(i.image_id) ?? `${IPH}${i.image_id}` })) }));
    }

    const n = want.copies;
    for (let i = 0; i < n; i++) {
      const c: WizValue = JSON.parse(JSON.stringify(base));
      const tag = n > 1 ? i + 1 : null;
      c.campaign.name = suffixed(v.campaign.name, tag);
      c.adgroup.name = suffixed(v.adgroup.name, tag);
      if (v.creative.ad_name) c.creative.ad_name = suffixed(v.creative.ad_name, tag);
      c.rid = { campaign: shiftRid(v.rid.campaign, g), adgroup: shiftRid(v.rid.adgroup, g) };
      // Which posts / Spark items / videos this copy gets: picked by hand, else split (in the order picked) across this
      // account's copies or across every copy, else all of them. Keys come from the form; base holds this account's IDs.
      // Hand-picked keys no longer in the form (post removed, or cleared by "Laras & cipta semula") are ignored.
      const o = want.ov.copy?.[i] ?? {};
      const own = (o.items ?? []).filter((x) => keys.includes(x));
      const mine = new Set(own.length ? own
        : distribute === "all" && !alt && shared > 1 ? shareItems(keys, gs, shared)
        : distribute && n > 1 ? shareItems(keys, i, n) : keys);
      // Keys are the source IDs (the form's, or this account's own videos); base holds this account's IDs in the same order.
      const srcVideos = alt ? [...v.creative.videos, ...alt.videos] : v.creative.videos;
      c.creative.posts = base.creative.posts.filter((_, j) => mine.has(`p:${v.creative.posts[j].item_id}`));
      c.creative.auth_items = base.creative.auth_items.filter((_, j) => mine.has(`a:${v.creative.auth_items[j]}`));
      c.creative.videos = base.creative.videos.filter((_, j) => mine.has(`v:${srcVideos[j].video_id}`));
      if (o.name) c.campaign.name = o.name;
      if (o.budget != null) { if (cbo) c.campaign.budget = o.budget; else c.adgroup.budget = o.budget; }
      if (o.bid_price != null && c.adgroup.bid === "MANUAL") c.adgroup.bid_price = o.bid_price;
      if (o.event) c.adgroup.event = o.event;
      if (o.landing_url != null && c.adgroup.landing === "WEBSITE") c.creative.landing_url = o.landing_url;
      copies.push({ adv: m.advertiser_id, adv_name: m.name, copy: g, of: n, value: c });
      g++;
      if (!alt) gs++;
    }

    // The assets this account's copies use that aren't in it yet — copied once, before its first copy.
    if (!m.primary) {
      // WP-07 first (small, and the copies' checks rely on them): pixel link, audience shares (10 per request), identity.
      const at = { adv: m.advertiser_id, adv_name: m.name, src_adv: primary, lib: null };
      if (link) assets.push({ ...at, kind: "pixel", src: v.adgroup.pixel_id, name: m.pixel?.name || v.adgroup.pixel_id, bc_id: link.bc_id, bc_name: link.name, code: link.code });
      if (share)
        for (let i = 0; i < m.audiences.missing.length; i += 10) {
          const part = m.audiences.missing.slice(i, i + 10);
          assets.push({ ...at, kind: "audience", src: part[0].id, name: part.map((x) => x.name).join(", ").slice(0, 200), ids: part.map((x) => x.id) });
        }
      if (make) assets.push({ ...at, kind: "identity", src: make.id, name: make.name, avatar: make.avatar });
      const used = new Set(copies.filter((x) => x.adv === m.advertiser_id).flatMap((x) => [
        ...x.value.creative.videos.map((y) => y.video_id), ...x.value.creative.carousels.flatMap((cr) => cr.images.map((im) => im.image_id)),
      ]));
      const lib = await libraryTargets(bid, primary, v.creative.videos.map((x) => x.video_id), m.advertiser_id);
      for (const x of v.creative.videos)
        if (used.has(`${VPH}${x.video_id}`) && !assets.some((a) => a.adv === m.advertiser_id && a.kind === "video" && a.src === x.video_id))
          assets.push({ adv: m.advertiser_id, adv_name: m.name, kind: "video", src: x.video_id, src_adv: primary, lib: lib.get(x.video_id)?.lib ?? null, name: x.name || x.video_id });
      for (const im of m.images)
        if (used.has(`${IPH}${im.src}`) && !assets.some((a) => a.adv === m.advertiser_id && a.kind === "image" && a.src === im.src))
          assets.push({ adv: m.advertiser_id, adv_name: m.name, kind: "image", src: im.src, src_adv: primary, lib: null, name: `image_${im.src}` });
    }
  }
  return { base: v, primary, copies, assets, accounts, ovs: Object.fromEntries([...byAdv.values()].map((a) => [a.advertiser_id, a.ov])) as Record<string, BatchOv> };
}

/** Plan every copy against its own account (check = the preview / commit checks: identity, pixel, page, app, audiences, name). */
export async function planBatch(bid: number, raw: any, picked: BatchAccountIn[], distribute: BatchDistribute, opts: { check?: boolean } = {}) {
  const b = await buildCopies(bid, raw, picked, distribute);
  const plans: { copy: BatchCopy; plan: WizPlan }[] = [];
  for (const c of b.copies) {
    try {
      plans.push({ copy: c, plan: await planWizard(bid, c.value, { check: opts.check, pending: pendingFor(b.assets, c.adv) }) });
    } catch (e: any) {
      throw new Error(`${c.adv_name} · ${c.value.campaign.name} · ${String(e?.message || e)}`);
    }
  }
  const items = b.assets.length + plans.reduce((n, p) => n + p.plan.steps.length + (p.plan.value.campaign.enable ? 1 : 0), 0);
  if (items > BATCH_LIMITS.items) throw new Error(`Terlalu banyak langkah (${items}) — kurangkan salinan atau video (maksimum ${BATCH_LIMITS.items}).`);
  return { ...b, plans, items };
}

/* ── Asset copies, as the task runs them ───────────────────────── */

/** What an account will have once its WP-07 steps ran (the copies' checks accept these before they exist). */
export function pendingFor(assets: BatchAsset[], adv: string): WizPending {
  const mine = assets.filter((a) => a.adv === adv);
  return {
    pixels: mine.filter((a) => a.kind === "pixel").map((a) => a.src),
    audiences: mine.filter((a) => a.kind === "audience").flatMap((a) => a.ids ?? [a.src]),
    identities: mine.filter((a) => a.kind === "identity").map((a) => `${DPH}${a.src}`),
  };
}

/**
 * The request for one step before an account's copies. Video / image: the upload (live: reads the source from TikTok
 * or signs the Pustaka Video file first). Pixel link / audience share: the exact request. Identity: the create request
 * (the task uploads the avatar first — assetRequests shows both).
 */
export async function assetStepRequest(bid: number, a: BatchAsset, live: boolean): Promise<{ path: string; body: Record<string, unknown>; name: string }> {
  if (a.kind === "pixel")
    return { path: "/bc/pixel/link/update/", name: a.name, body: { bc_id: a.bc_id, pixel_code: a.code, advertiser_ids: [a.adv], relation_status: "LINK" } };
  if (a.kind === "audience")
    return { path: "/dmp/custom_audience/share/", name: a.name, body: { advertiser_id: a.src_adv, custom_audience_ids: a.ids ?? [a.src], shared_advertiser_ids: [a.adv] } };
  if (a.kind === "identity")
    return { path: "/identity/create/", name: a.name, body: { advertiser_id: a.adv, display_name: a.name.slice(0, 100), image_uri: "<ID avatar baharu>" } };
  const stamp = Date.now().toString(36).slice(-6);
  const stem = (s: string) => s.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[^\w.\- ]+/g, "_").slice(0, 90) || "video";
  if (a.kind === "video") {
    let url = "<pautan video sumber — dibaca semasa langkah ini dijalankan>";
    let name = a.name;
    let ext = "mp4";
    if (a.lib != null) {
      const row = await db.prepare("SELECT name, path FROM ads_videos WHERE id = ? AND brand_user_id = ?").get<{ name: string; path: string }>(a.lib, bid);
      if (!row) throw new Error("Video Pustaka Video ini sudah dipadam.");
      name = row.name;
      ext = row.path.split(".").pop() || "mp4";
      if (live) {
        const { data } = await storageAdmin().storage.from(VIDEO_BUCKET).createSignedUrl(row.path, 900);
        if (!data?.signedUrl) throw new Error("Storan tidak dapat menyediakan pautan video.");
        url = data.signedUrl;
      }
    } else if (live) {
      const tok = await token(bid);
      const d = await withTtContext(bid, "ui", 15_000, () => ttFetch("/file/video/ad/info/", { token: tok, bigIntSafe: true, query: { advertiser_id: a.src_adv, video_ids: [a.src] } }));
      const x = (Array.isArray(d?.list) ? d.list : [])[0];
      const got = httpsOrNull(x?.preview_url);
      if (!got) throw new Error("Video sumber tidak dapat dibaca dari TikTok — cuba semula sebentar lagi.");
      url = got;
      if (x?.file_name) name = str(x.file_name);
      const fx = str(x?.format).toLowerCase();
      if (/^(mp4|mov|mpeg|avi)$/.test(fx)) ext = fx;
    }
    return {
      path: "/file/video/ad/upload/", name,
      body: { advertiser_id: a.adv, upload_type: "UPLOAD_BY_URL", video_url: url, file_name: `${stem(name)}_${stamp}.${ext}` },
    };
  }
  let url = "<pautan imej sumber — dibaca semasa langkah ini dijalankan>";
  if (live) {
    const tok = await token(bid);
    const d = await withTtContext(bid, "ui", 15_000, () => ttFetch("/file/image/ad/info/", { token: tok, bigIntSafe: true, query: { advertiser_id: a.src_adv, image_ids: [a.src] } }));
    const x = (Array.isArray(d?.list) ? d.list : [])[0];
    const got = httpsOrNull(x?.image_url);
    if (!got) throw new Error("Imej sumber tidak dapat dibaca dari TikTok — cuba semula sebentar lagi.");
    url = got;
  }
  return { path: "/file/image/ad/upload/", name: a.name, body: { advertiser_id: a.adv, upload_type: "UPLOAD_BY_URL", image_url: url, file_name: `${stem(a.name)}_${stamp}` } };
}

/** The new asset's ID in TikTok's answer to an upload. */
export function assetNewId(kind: BatchAsset["kind"], data: any): string | null {
  const d = Array.isArray(data) ? data[0] : Array.isArray(data?.list) ? data.list[0] : data;
  const v = kind === "video" ? d?.video_id : d?.image_id ?? d?.id;
  return v != null && str(v) ? str(v) : null;
}

/** Remember a live copy (reused by later batches); a Pustaka Video copy also shows in its Push Log. */
export async function recordAssetCopy(bid: number, actor: Actor, jobId: number, a: BatchAsset, target: string, auditId: number | null) {
  await db
    .prepare(
      `INSERT INTO ads_asset_copies (brand_user_id, kind, source_advertiser_id, source_id, advertiser_id, target_id, job_id) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(bid, a.kind, a.src_adv, a.src, a.adv, target, jobId);
  if (a.kind === "video" && a.lib != null)
    await db
      .prepare(
        `INSERT INTO ads_video_pushes (brand_user_id, video_id, video_name, advertiser_id, advertiser_name, mode, status, tiktok_video_id, error, audit_id, created_by, created_by_name)
         SELECT ?, v.id, v.name, ?, ?, 'live', 'success', ?, NULL, ?, ?, ? FROM ads_videos v WHERE v.id = ? AND v.brand_user_id = ?`
      )
      .run(bid, a.adv, a.adv_name, target, auditId || null, actor.id, actor.name, a.lib, bid);
}

/** Every request one step sends, for the preview (an identity: its avatar upload, then the create). */
export async function assetRequests(bid: number, a: BatchAsset): Promise<{ name: string; path: string; body: Record<string, unknown> }[]> {
  const r = await assetStepRequest(bid, a, false);
  if (a.kind !== "identity") return [r];
  return [
    { name: `${a.name} (avatar)`, path: "/file/image/ad/upload/", body: { advertiser_id: a.adv, upload_type: "UPLOAD_BY_URL", image_url: "<avatar identiti sumber>", file_name: `avatar_${a.name.replace(/[^\w.\- ]+/g, "_").slice(0, 60)}` } },
    r,
  ];
}

const STEP: Record<BatchAsset["kind"], string> = { video: "vcopy", image: "icopy", pixel: "pxlink", audience: "audshare", identity: "idcopy" };
/** The item step of one asset: vcopy:/icopy:<source ID>, pxlink:<pixel>, audshare:<first audience>, idcopy:<identity>. */
export const assetStep = (a: BatchAsset) => `${STEP[a.kind]}:${a.src}`;
export const isAssetStep = (step: string) => /^(vcopy|icopy|pxlink|audshare|idcopy):/.test(step);
/** The placeholder a step's new ID replaces in the copies (a linked pixel / shared audience keeps its ID: none). */
export const assetPlaceholder = (step: string): string | null =>
  step.startsWith("vcopy:") ? VPH + step.slice(6) : step.startsWith("icopy:") ? IPH + step.slice(6) : step.startsWith("idcopy:") ? DPH + step.slice(7) : null;

/** The task item of one asset step: object type, action and the "after" shown in the task and audit. */
export function assetItem(a: BatchAsset): { object_type: string; action: string; after: Record<string, unknown> } {
  if (a.kind === "pixel") return { object_type: "pixel", action: "pixel_link", after: { pixel: a.name, pixel_code: a.code, business_center: a.bc_name ?? a.bc_id, relation_status: "LINK" } };
  if (a.kind === "audience") return { object_type: "audience", action: "audience_share", after: { audiences: a.name, from_advertiser: a.src_adv } };
  if (a.kind === "identity") return { object_type: "identity", action: "create", after: { identity: a.name, from_advertiser: a.src_adv } };
  return { object_type: "asset", action: "upload", after: { asset: a.name, kind: a.kind, from_advertiser: a.src_adv } };
}

/** Why an account's copies were stopped when one of its steps failed (Cuba semula re-opens them by this text). */
const FAIL: Record<string, string> = {
  vcopy: "Salinan video/imej ke akaun ini gagal.", icopy: "Salinan video/imej ke akaun ini gagal.",
  pxlink: "Pixel tidak dapat dipautkan ke akaun ini.", audshare: "Audiens tidak dapat dikongsi ke akaun ini.",
  idcopy: "Identiti tidak dapat dicipta dalam akaun ini.",
};
export const assetFailMsg = (step: string) => FAIL[step.split(":")[0]] ?? FAIL.vcopy;
export const ASSET_FAIL_MSGS = [...new Set(Object.values(FAIL))];

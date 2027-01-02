import db from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { TikTokError, decryptToken, ttFetchMeta } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";

/**
 * THE one place an ads WRITE can happen (Run Iklan GMV / Run Iklan Smart+).
 *
 *  - Mode: env ADS_WRITE_MODE = off | dry_run | live. Unset or unknown = dry_run, so nothing reaches
 *    TikTok until someone deliberately sets "live" on the server. "live" applies ONLY to the brands listed in
 *    env ADS_WRITE_LIVE_BRANDS (comma-separated brand user ids, e.g. "129", or "*" = every brand); every other
 *    brand — and every brand when the list is empty — stays dry_run (adsWriteModeFor). Demo brands are always dry_run.
 *  - Per action: for a live brand only the write actions in LIVE_ACTIONS (proven live in a supervised
 *    test) are sent; any other action is blocked with NOT_OPEN ("Akan dibuka selepas ujian"), never
 *    rehearsed. Auto Rules (actor role "rule") are never sent. Brands in env ADS_WRITE_TEST_BRANDS
 *    (supervised tests only) send every action. Brands that are not live (and demo brands) keep the
 *    dry_run practice for every action.
 *      off      every write is refused (audited as "blocked");
 *      dry_run  the whole flow runs (checks, confirm, the exact request) and is written to the audit
 *               log as "dry_run" — no call to TikTok;
 *      live     the request is sent, the answer audited, then the object re-read to confirm.
 *  - Gates, all must pass: admin kill switch off; the brand's switch for that platform on (tab
 *    Sambungan: "Kawalan iklan GMV Max" / "Kawalan iklan TTAM"); the
 *    token can reach the endpoint family (scope check); and — called from a route — a human click.
 *    Non-click paths: (1) the batch worker (cron) runs ONLY items a human confirmed in a batch preview
 *    (Batch Create / bulk bar / Copy & Rebuild), one at a time, each still through runWrite; (2) later
 *    (P2) Auto Rules in "Auto penuh" mode, allowed only per brand by the owner's switch AND
 *    ADS_WRITE_MODE=live; (3) Auto Ads (lib/autoAds.ts, owner 29 Dec 2026): while the brand's own switch is on, budget and
 *    ROI target of campaigns with a LIVE on air only. Nothing else may call runWrite without a click.
 *  - Limits: writes use the ads:write limiter group (≤30/min, top priority) and run one at a time
 *    per ad account (ads_write_locks).
 *  - Audit (ads_write_audit): who, when, brand, account, object, action, before → after, warnings,
 *    request path + body (never a token), TikTok code / message / request_id, mode, re-read result.
 */
export type WriteMode = "off" | "dry_run" | "live";

export function adsWriteMode(): WriteMode {
  const v = String(process.env.ADS_WRITE_MODE ?? "").trim().toLowerCase();
  return v === "live" ? "live" : v === "off" ? "off" : "dry_run";
}

const idList = (v: string | undefined) =>
  String(v ?? "").split(/[\s,]+/).map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0);

/** Brands allowed to write for real when ADS_WRITE_MODE=live (env ADS_WRITE_LIVE_BRANDS="129,130"). Empty = none. */
export function liveBrands(): number[] {
  return idList(process.env.ADS_WRITE_LIVE_BRANDS);
}
/** ADS_WRITE_LIVE_BRANDS="*": every (non-demo) brand is live, no redeploy per new brand. */
export function allBrandsLive(): boolean {
  return String(process.env.ADS_WRITE_LIVE_BRANDS ?? "").split(/[\s,]+/).includes("*");
}
/** Supervised-test brands (env ADS_WRITE_TEST_BRANDS): every action is sent, not only LIVE_ACTIONS. */
export function testBrands(): number[] {
  return idList(process.env.ADS_WRITE_TEST_BRANDS);
}

/** The write mode for one brand: "live" only when the server is live AND the brand is on the live list. */
export function adsWriteModeFor(bid: number): WriteMode {
  const m = adsWriteMode();
  if (m !== "live") return m;
  return allBrandsLive() || liveBrands().includes(Number(bid)) || testBrands().includes(Number(bid)) ? "live" : "dry_run";
}

/**
 * Write actions proven live, each in a supervised test with a read-back from TikTok. Key =
 * family:object:action, family = gmv_max | ttam (TikTok Ads Manager endpoints) | smart_plus (/smart_plus/...).
 * Add a key only after its own live test (OWNER_OPENED below holds the ones opened without one).
 */
export const LIVE_ACTIONS: Record<string, string> = {
  // GMV Max — 112 / COMEBACK 1, 22 Dec 2026 (audit #578–#588)
  "gmv_max:campaign:create_live": "Cipta kempen LIVE",
  // GMV Max Product — 122 / MEDIPEEL, 29 Dec 2026: tasks #94 (1 product) and #96 (4 products) created with a future start
  // and paused by the task's second step; #95 = Salin & Bina Semula of a stopped campaign. Each read back from TikTok, all
  // three then deleted. Not covered: hand-picked videos (those products had none) and a source that is still running
  // (its pause step is "status" below, proven on its own).
  "gmv_max:campaign:create_product": "Cipta kempen Produk",
  "gmv_max:campaign:copy": "Salin & Bina Semula kempen Produk",
  "gmv_max:campaign:status": "Hidupkan / henti sementara",
  "gmv_max:campaign:rename": "Nama",
  "gmv_max:campaign:budget_roi": "Bajet & ROI (termasuk edit pukal)",
  "gmv_max:campaign:end_time": "Masa tamat",
  "gmv_max:campaign:auto_budget": "Auto bajet",
  "gmv_max:campaign:promotion_days": "Hari promosi",
  "gmv_max:campaign:delete": "Padam",
  // GMV Max — 112 / kooreydhab1 "test 245" (stopped), 27 Dec 2026 (audit #630 off, #631 back on; read-back matched)
  "gmv_max:campaign:affiliate_posts": "Video affiliate",
  // GMV Max — 112 / EVPO-7 "8/11/25" (stopped), 27 Dec 2026 (audit #632 ON, #633 back OFF; read-back matched)
  "gmv_max:campaign:accelerate_testing": "Uji video baru",
  // Post Khas (shop level) — 112 / COMEBACK 1, 27 Dec 2026: #634 created post 7723467267639446805, #635 deleted it;
  // the fixed-batch list then showed it gone 3/3 while a real post was found 3/3.
  "gmv_max:custom_post:create": "Cipta post khas",
  "gmv_max:custom_post:delete": "Buang post khas",
  // TTAM — 129 / AITHI, 17 Dec 2026 (audit #87–#93, #271) and 22 Dec 2026 (#589–#594)
  "ttam:campaign:create": "Cipta kempen",
  "ttam:adgroup:create": "Cipta ad group",
  "ttam:ad:create": "Cipta iklan",
  "ttam:campaign:status": "Hidupkan / henti sementara kempen",
  "ttam:adgroup:status": "Hidupkan / henti sementara ad group",
  "ttam:ad:status": "Hidupkan / henti sementara iklan",
  "ttam:campaign:rename": "Nama kempen",
  "ttam:adgroup:rename": "Nama ad group",
  "ttam:ad:rename": "Nama iklan",
  "ttam:adgroup:budget": "Bajet ad group",
  // Salin Pantas (same account, paused): task #76, audit #596–#598 — its writes are the create keys above.
  "ttam:campaign:copy": "Salin kempen (Salin Pantas)",
  // Pustaka Video → tolak ke akaun iklan: /file/video/ad/upload/, 129, 17 Dec (audit #111). Image uploads stay closed.
  "ttam:asset:upload_video": "Muat naik video ke akaun iklan",
  "aset:videos": "Pustaka Video — tolak ke akaun iklan",
  // Smart+ (Cipta Iklan) — 129 / AITHI, 22 Dec 2026: batch #82 (audit #619–#623) built campaign → ad group → Dynamic CTA
  // → video cover → ad; #624/#625 on/off, #626 delete; #607/#610/#613/#618 the clean-up delete after a failed step.
  "smart_plus:campaign:create": "Cipta kempen Smart+",
  "smart_plus:adgroup:create": "Cipta ad group Smart+",
  "smart_plus:ad:create": "Cipta iklan Smart+",
  "smart_plus:campaign:status": "Hidupkan / henti sementara kempen Smart+",
  "smart_plus:campaign:delete": "Padam kempen Smart+ (termasuk pembersihan selepas langkah gagal)",
  // Smart+ edits — 129 / AITHI, 28 Dec 2026: job #86 built a stopped campaign (audit #636–#640), then #641–#643 rename
  // campaign / ad group / ad, #644 ad group budget 20→21, #645/#646 ad group on/off, #647/#648 ad off/on (each read
  // back from TikTok), #649 delete. The campaign stayed stopped throughout (no spend). Campaign budget (CBO), creative
  // on/off, ad edit and appeal are not in this test and stay closed.
  "smart_plus:campaign:rename": "Nama kempen Smart+",
  "smart_plus:adgroup:rename": "Nama ad group Smart+",
  "smart_plus:ad:rename": "Nama iklan Smart+",
  "smart_plus:adgroup:budget": "Bajet ad group Smart+",
  "smart_plus:adgroup:status": "Hidupkan / henti sementara ad group Smart+",
  "smart_plus:ad:status": "Hidupkan / henti sementara iklan Smart+",
  // Smart+ CBO + creatives — 129 / AITHI, 28 Dec 2026: job #88 built a stopped CBO campaign (RM50/day, 2 videos; audit
  // #659–#665), then #666 campaign budget 50→51, #667/#668 one creative off/on (each read back from TikTok), #669 delete.
  // The campaign stayed stopped throughout (no spend). Ad edit and appeal stay closed (no test material: appeal needs a
  // rejected ad).
  "smart_plus:campaign:budget": "Bajet kempen Smart+ (CBO / had kempen)",
  "smart_plus:creative:creative_status": "Hidupkan / matikan kreatif Smart+",
  // Live test 28 Dec 2026 on AITHI (#708: texts + landing page, read back). Fixed CTAs stay refused in lib/adsSmart.ts.
  "smart_plus:ad:ad_edit": "Edit teks dan laman destinasi iklan Smart+",
  // Steps inside that chain: Dynamic CTA portfolio (/creative/portfolio/create/, #616/#621) and the video's own cover
  // image (/file/image/ad/upload/ from the video's cover URL, #622). Other image uploads stay closed.
  "ttam:asset:create": "Portfolio CTA dinamik",
  "ttam:asset:upload_cover": "Kulit video (gambar pertama video)",
  // Kolam Audiens — 129 / AITHI, 28 Dec 2026: audit #680 rule audience (ENGAGEMENT, PLAY 6S, 30 days) created and read
  // back from TikTok (is_valid false = still filling), then deleted from the page (type-the-name confirm).
  // Lookalike — 122 / MEDIPEEL, 29 Dec 2026: audit #724 NARROW lookalike of a 17,181-person shop buyer audience, read back,
  // then deleted (a seed under 1,000 people is refused, 40002).
  "ttam:audience:create": "Cipta audiens (kolam audiens)",
  "ttam:audience:lookalike": "Cipta audiens lookalike",
  "ttam:audience:delete": "Padam audiens",
  // Aset → Komen Iklan, blocked words: live-tested on AITHI 28 Dec 2026 — audit #684 add "qa2812test" (verified in the
  // list read back), audit #685 delete (verified gone). Comment hide / show / reply stay closed until a supervised run on
  // an ad that really has comments (AITHI has none).
  "ttam:blocked_word:create": "Tambah perkataan disekat (komen iklan)",
  "ttam:blocked_word:delete": "Padam perkataan disekat (komen iklan)",
  // Aset → Ikatan Akaun Iklan → Akaun TikTok, creator QR: live-tested on AITHI 28 Dec 2026 — audit #690
  // (/bc/asset/account/authorization/, code 0, link received and drawn as a QR; the link itself is not stored). Nothing
  // changes until the account owner scans and allows it in the TikTok app. Paut / Nyahpaut: see below.
  "ttam:bc:creator_qr": "Jana kod QR akses akaun TikTok creator",
  // 28 Dec 2026, AITHI: #710 unlinked and #711 linked back its own TikTok account; each read back from TikTok.
  "ttam:tt_account:tt_link": "Pautkan akaun TikTok kepada akaun iklan",
  "ttam:tt_account:tt_unlink": "Nyahpaut akaun TikTok daripada akaun iklan",
  // Manual (TTAM) ad edit: live-tested on AITHI 28 Dec 2026 on two paused test campaigns. Audit #695 (/ad/update/, text
  // only, REACH ad) and #700 (text + CTA LEARN_MORE -> SHOP_NOW + landing URL, TRAFFIC ad): code 0, read-back applied with
  // no other field changed. Both test campaigns deleted (#701, #702).
  "ttam:ad:ad_edit": "Edit teks, CTA dan laman destinasi iklan",
};

/**
 * Opened on the owner's decision (29 Dec 2026) WITHOUT a supervised live test: each needs something the test brands do
 * not have (a client's running campaign, a rejected ad, an ad with comments, a creator's Spark code, a second BC member).
 * Move a key to LIVE_ACTIONS once its first real use reads back right in ads_write_audit.
 */
export const OWNER_OPENED: Record<string, string> = {
  "gmv_max:campaign:creative": "Buang / pulihkan video dalam kempen",
  "gmv_max:campaign:session_create": "Max Delivery / Creative Boost — mula",
  "gmv_max:campaign:session_update": "Max Delivery / Creative Boost — ubah",
  "gmv_max:campaign:session_delete": "Max Delivery / Creative Boost — tamat",
  "smart_plus:ad:appeal": "Rayuan iklan Smart+",
  "ttam:adgroup:appeal": "Rayuan ad group",
  "ttam:ad:appeal": "Rayuan iklan",
  "ttam:comment:status": "Sorok / papar komen iklan",
  "ttam:comment:reply": "Balas komen iklan",
  "ttam:asset:upload_image": "Muat naik gambar ke akaun iklan",
  "ttam:identity:identity_create": "Salin identiti tersuai ke akaun iklan lain",
  "ttam:audience:audience_share": "Kongsi audiens antara akaun iklan",
  "aset:material": "Salin Bahan antara akaun iklan",
  "aset:bc": "Ikatan Akaun Iklan (Pixel & ahli BC)",
  "ttam:pixel:pixel_link": "Pautkan Pixel kepada akaun iklan",
  "ttam:bc_member:bc_assign": "Beri ahli BC akses akaun iklan",
  "ttam:bc_member:bc_unassign": "Buang akses ahli BC",
  "aset:spark": "Kod Spark Ads",
  "ttam:spark_post:authorize": "Tambah siaran Spark Ads dengan kod",
  "ttam:spark_post:unbind": "Buang siaran Spark Ads",
};

/** The allowlist key of one write (see LIVE_ACTIONS). */
export function writeKey(w: { platform: string; objectType: string | null; action: string; keyAction?: string; path?: string; body?: Record<string, unknown> }): string {
  const fam = w.platform === "gmv_max" ? "gmv_max" : String(w.path ?? "").startsWith("/smart_plus/") ? "smart_plus" : "ttam";
  if (w.keyAction) return `${fam}:${w.objectType ?? "-"}:${w.keyAction}`;
  let action = w.action;
  if (fam === "gmv_max" && w.objectType === "campaign" && action === "create")
    action = String(w.body?.shopping_ads_type ?? "").toUpperCase() === "LIVE" ? "create_live" : "create_product";
  if (w.objectType === "asset" && action === "upload")
    action = /\/video\//.test(String(w.path ?? "")) ? "upload_video" : "upload_image";
  return `${fam}:${w.objectType ?? "-"}:${action}`;
}

export const NOT_OPEN = "Akan dibuka selepas ujian — tindakan ini belum diuji secara langsung dengan TikTok.";
export const RULE_NOT_OPEN = "Peraturan Auto belum dibenarkan bertindak sendiri — gunakan Cadangan (anda luluskan setiap tindakan).";

/** Keys opened after a supervised test without a code change (env ADS_WRITE_EXTRA_ACTIONS, comma-separated, redeploy to apply). */
export function extraActions(): string[] {
  return String(process.env.ADS_WRITE_EXTRA_ACTIONS ?? "").split(",").map((s) => s.trim())
    .filter((s) => /^[a-z_]+:[a-z_-]+:[a-z_]+$/.test(s) && !(s in LIVE_ACTIONS));
}

/** May this write go to TikTok (the brand is live)? Proven or owner-opened actions only; never an Auto Rule; test brands send all. */
export function actionOpen(bid: number, key: string, actorRole?: string): boolean {
  if (actorRole === "rule") return false;
  // Auto Ads (lib/autoAds.ts, the brand's own switch): the daily budget and ROI target of a GMV Max campaign, nothing else.
  if (actorRole === "auto_ads") return key === "gmv_max:campaign:budget_roi";
  if (testBrands().includes(Number(bid))) return true;
  return key in LIVE_ACTIONS || key in OWNER_OPENED || extraActions().includes(key);
}

export async function killSwitchOn(): Promise<boolean> {
  return (await getSetting("ads_kill_switch").catch(() => null)) === "on";
}

export type AdsControl = {
  /** Sambungan → "Kawalan iklan GMV Max" (Run Iklan GMV) and "Kawalan iklan TTAM" (Run Iklan TTAM). Default off. */
  gmv_enabled: boolean; smart_enabled: boolean;
  max_daily_budget: number | null; max_raise_pct: number; max_cut_pct: number;
  roi_floor: number | null; max_actions_day: number | null;
};

export async function brandAdsControl(bid: number): Promise<AdsControl> {
  const r = await db
    .prepare(
      `SELECT gmv_enabled, smart_enabled, max_daily_budget::float8 AS max_daily_budget, max_raise_pct, max_cut_pct,
              roi_floor::float8 AS roi_floor, max_actions_day
         FROM brand_ads_control WHERE brand_user_id = ?`
    )
    .get<AdsControl>(bid)
    .catch(() => null);
  return r ? { ...r, gmv_enabled: !!r.gmv_enabled, smart_enabled: !!r.smart_enabled }
    : { gmv_enabled: false, smart_enabled: false, max_daily_budget: null, max_raise_pct: 100, max_cut_pct: 50, roi_floor: null, max_actions_day: null };
}

/** The brand's switch for one platform. */
export const controlOn = (c: AdsControl, platform: "gmv_max" | "smart_plus") => (platform === "gmv_max" ? c.gmv_enabled : c.smart_enabled);
/** The switch names (BM), as shown in Sambungan. */
export const CONTROL_NAME = { gmv_max: "Kawalan iklan GMV Max", smart_plus: "Kawalan iklan TTAM" } as const;

/** Scope families: one read endpoint stands for what the token may do in that family. */
export const SCOPE_PROBE = {
  gmv_max: "/gmv_max/campaign/get/",
  smart_plus: "/smart_plus/campaign/get/",
} as const;
export type Platform = keyof typeof SCOPE_PROBE;

const SCOPE_TTL_MIN = 30;

/**
 * Can this brand's ads token use the platform's endpoints? Asks TikTok with one cheap read at most
 * every 30 min (a fresh "no permission" answer, code 40001, means the token predates the approved
 * scopes → "Sambung semula"). Demo brands: always yes (nothing goes to TikTok).
 */
export async function scopeOk(bid: number, platform: Platform, force = false): Promise<{ ok: boolean; code: number | null; message: string | null; checked_at: string | null; noAccount?: boolean }> {
  const conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(bid);
  if (!conn) return { ok: false, code: null, message: "Tiada sambungan GMV Max", checked_at: null };
  if (conn.demo) return { ok: true, code: null, message: null, checked_at: null };
  if (!conn.access_token_enc) return { ok: false, code: null, message: "Tiada token", checked_at: null };
  const endpoint = SCOPE_PROBE[platform];
  const cached = await db
    .prepare(
      `SELECT ok, code, message, checked_at::text AS checked_at FROM ads_scope_checks
        WHERE brand_user_id = ? AND endpoint = ? AND checked_at > now() - make_interval(mins => ?)`
    )
    .get<{ ok: boolean; code: number | null; message: string | null; checked_at: string }>(bid, endpoint, SCOPE_TTL_MIN);
  if (cached && !force) return cached;
  // GMV Max: an account matched to the shop. TTAM: that, or a TTAM-only account the brand ticked.
  const adv = await db
    .prepare(
      platform === "gmv_max"
        ? "SELECT advertiser_id FROM tiktok_ads_links WHERE brand_user_id = ? AND selected AND store_id <> '' ORDER BY advertiser_id LIMIT 1"
        : "SELECT advertiser_id FROM tiktok_ads_links WHERE brand_user_id = ? AND (selected OR ttam_linked) ORDER BY advertiser_id LIMIT 1"
    )
    .get<{ advertiser_id: string }>(bid);
  // Nothing linked yet is not a missing permission: reconnecting would not help.
  if (!adv) return { ok: false, code: null, message: "Tiada akaun iklan dipadankan lagi", checked_at: null, noAccount: true };
  const token = decryptToken(conn.access_token_enc);
  const query: Record<string, unknown> = platform === "gmv_max"
    ? { advertiser_id: adv.advertiser_id, filtering: { gmv_max_promotion_types: ["LIVE_GMV_MAX"] }, page_size: 1 }
    : { advertiser_id: adv.advertiser_id, page_size: 1 };
  let ok = true, code: number | null = null, message: string | null = null;
  try {
    await withTtContext(bid, "ui", 15_000, () => ttFetchMeta(endpoint, { token, query, timeoutMs: 10_000 }));
  } catch (e: any) {
    code = e instanceof TikTokError ? e.code : null;
    message = String(e?.message || e).slice(0, 200);
    // Only a permission answer locks the feature; a rate / network hiccup keeps the last verdict.
    if (code === 40001 || /permission/i.test(message)) ok = false;
    else return cached ?? { ok: true, code, message, checked_at: null };
  }
  await db
    .prepare(
      `INSERT INTO ads_scope_checks (brand_user_id, endpoint, ok, code, message, checked_at) VALUES (?, ?, ?, ?, ?, now())
       ON CONFLICT (brand_user_id, endpoint) DO UPDATE SET ok = EXCLUDED.ok, code = EXCLUDED.code,
         message = EXCLUDED.message, checked_at = now()`
    )
    .run(bid, endpoint, ok, code, message);
  return { ok, code, message, checked_at: new Date().toISOString() };
}

/** A Seller Center shop connected (and selected): a FIRST TikTok Ads connection needs it, since ad accounts are matched by its shop id. */
export async function hasShopConnected(bid: number): Promise<boolean> {
  const r = await db
    .prepare(
      `SELECT 1 AS x FROM tiktok_shop_shops s
         JOIN tiktok_shop_connections c ON c.brand_user_id = s.brand_user_id AND c.revoked_at IS NULL
        WHERE s.brand_user_id = ? AND s.selected LIMIT 1`
    )
    .get<{ x: number }>(bid);
  return !!r;
}

/**
 * Right after a TikTok Ads (re)connect: each Sambungan switch ("Kawalan iklan GMV Max" / "Kawalan iklan
 * TTAM") that NO ONE has ever flipped is turned ON, if TikTok confirms the new token reaches that
 * platform (a fresh scope check, not a guess). A switch a person already set — on or off — is never
 * touched. Audited as control_toggle with after.auto = "connect". Every write still needs its own click.
 */
export async function autoEnableControls(bid: number, who: { id: number | null; name: string | null; role: string | null }): Promise<Platform[]> {
  const conn = await db.prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?").get<{ demo: boolean }>(bid);
  if (!conn || conn.demo) return [];
  const touched = new Set(
    (await db
      .prepare("SELECT DISTINCT platform FROM ads_write_audit WHERE brand_user_id = ? AND action = 'control_toggle'")
      .all<{ platform: string }>(bid)).map((r) => r.platform)
  );
  const cur = await brandAdsControl(bid);
  const done: Platform[] = [];
  for (const p of Object.keys(SCOPE_PROBE) as Platform[]) {
    if (touched.has(p) || controlOn(cur, p)) continue;
    const s = await scopeOk(bid, p, true).catch(() => null);
    // Only TikTok's own "yes" (a stored verdict); a timeout or rate limit leaves the switch off.
    if (!s?.ok || !s.checked_at) continue;
    const col = p === "gmv_max" ? "gmv_enabled" : "smart_enabled";
    await db
      .prepare(
        `INSERT INTO brand_ads_control (brand_user_id, ${col}, updated_at, updated_by) VALUES (?, true, now(), ?)
         ON CONFLICT (brand_user_id) DO UPDATE SET ${col} = true, updated_at = now(), updated_by = EXCLUDED.updated_by`
      )
      .run(bid, who.id);
    await db
      .prepare(
        `INSERT INTO ads_write_audit (brand_user_id, actor_user_id, actor_name, actor_role, platform, action, before, after, mode, status)
         VALUES (?, ?, ?, ?, ?, 'control_toggle', ?::text::jsonb, ?::text::jsonb, ?, 'ok')`
      )
      .run(bid, who.id, who.name, who.role, p, JSON.stringify({ enabled: false }), JSON.stringify({ enabled: true, auto: "connect" }), adsWriteModeFor(bid));
    done.push(p);
  }
  return done;
}

export type Gate = {
  allowed: boolean; mode: WriteMode; demo: boolean; reason: string | null; reasonKey: string | null;
  /** The brand is live but the asked action(s) are not open yet (blocked, reasonKey "not_open"). */
  notOpen?: boolean;
  /** Everything still in the way (e.g. reconnect AND the Sambungan switch), first = reason. */
  blockers: { key: string; reason: string }[];
};

/** Everything that must be true before a write (shown in the UI as the lock reason). */
export async function writeGate(bid: number, platform: Platform, keys?: string | string[]): Promise<Gate> {
  const own = keys == null ? [] : Array.isArray(keys) ? keys : [keys];
  // Our own settings (KPI targets, product costs): nothing goes to TikTok, so the ads control switch has no say.
  if (own.length && own.every((k) => k.startsWith("own:"))) return { allowed: true, mode: adsWriteModeFor(bid), demo: false, reason: null, reasonKey: null, blockers: [] };
  const g = await brandGate(bid, platform);
  // Asked about specific actions: for a live brand the ones not proven yet are locked.
  const ks = keys == null ? [] : Array.isArray(keys) ? keys : [keys];
  if (g.mode === "live" && !g.demo && ks.length && ks.some((k) => !actionOpen(bid, k))) {
    const blockers = [{ key: "not_open", reason: NOT_OPEN }, ...g.blockers];
    return { ...g, allowed: false, notOpen: true, reason: NOT_OPEN, reasonKey: "not_open", blockers };
  }
  return g;
}

async function brandGate(bid: number, platform: Platform): Promise<Gate> {
  const mode = adsWriteModeFor(bid);
  const conn = await db
    .prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean }>(bid);
  const demo = !!conn?.demo;
  const no = (reasonKey: string, reason: string): Gate => ({ allowed: false, mode, demo, reason, reasonKey, blockers: [{ key: reasonKey, reason }] });
  if (!conn) return no("no_conn", "Sambung akaun iklan TikTok dahulu di tab Sambungan.");
  if (mode === "off") return no("mode_off", "Kawalan iklan dimatikan di pelayan.");
  if (await killSwitchOn()) return no("kill", "Admin telah menghentikan semua kawalan iklan buat sementara.");
  // Brand-side steps: list both, reconnect first (the switch alone can't help a token without the scope).
  const blockers: Gate["blockers"] = [];
  const sc = demo ? null : await scopeOk(bid, platform);
  if (sc?.noAccount)
    blockers.push({
      key: "no_account",
      reason: platform === "gmv_max"
        ? "Tiada akaun iklan dipadankan lagi — akaun iklan GMV Max dipadankan ikut kedai TikTok Shop di tab Sambungan."
        : "Tiada akaun iklan dipadankan lagi — pilih akaun iklan di tab Sambungan.",
    });
  else if (sc && !sc.ok)
    blockers.push({ key: "scope", reason: "Token TikTok ini belum ada kebenaran kawalan iklan — sila sambung semula akaun iklan TikTok." });
  if (!controlOn(await brandAdsControl(bid), platform))
    blockers.push({
      key: "toggle",
      reason: platform === "gmv_max"
        ? "Hidupkan \"Kawalan iklan GMV Max\" di tab Sambungan dahulu."
        : "Hidupkan \"Kawalan iklan TTAM\" di tab Sambungan dahulu.",
    });
  if (blockers.length) return { allowed: false, mode, demo, reason: blockers[0].reason, reasonKey: blockers[0].key, blockers };
  return { allowed: true, mode, demo, reason: null, reasonKey: null, blockers: [] };
}

export type Actor = { id: number; name: string; role: string };

export type WriteInput = {
  bid: number; actor: Actor; platform: Platform;
  advertiserId: string; objectType: string; objectId: string | null; objectName: string | null;
  action: string; before: unknown; after: unknown; warnings?: string[];
  /** Allowlist only (LIVE_ACTIONS key): a narrower action name than `action`, e.g. the Cipta Iklan video cover
   *  "upload_cover" so it can be open while other image uploads stay closed. The audit keeps `action`. */
  keyAction?: string;
  /** The exact TikTok request (POST). */
  path: string; body: Record<string, unknown>;
  /** Live only: re-read the object after the write; its result is stored on the audit row.
   *  data = TikTok's response data (e.g. the new campaign_id of a create). */
  verify?: (token: string, data: any) => Promise<unknown>;
  /** Set when the write is one item of a batch (ads_batch_jobs.id): stamped on the audit row. */
  batchId?: number | null;
  /**
   * A try with a fallback (e.g. share a video by ID, else upload by URL): a TikTok refusal here says nothing about the
   * token or account access, so it raises no access alert (WP-02). Still gated, limited and audited like any write.
   */
  attempt?: boolean;
};
export type WriteResult = {
  auditId: number; mode: WriteMode; status: "dry_run" | "ok" | "error" | "blocked";
  code: number | null; message: string | null; requestId: string | null; verified: unknown; request: { path: string; body: unknown };
};

/** TikTok "too many concurrent updates" on a Smart+ update: wait, then one retry of the same request. */
const RETRY_CODE = 41021;
const RETRY_PATH = /^\/smart_plus\/.*update\/$/;
const RETRY_WAIT_MS = 3000;

/** Keys that must never be stored or echoed. */
const SECRET_KEY = /token|secret|password|auth_code|sign/i;
/** A signed URL's credential (e.g. Storage ?token=) — the URL is kept for the record, the token is not. */
const SIGNED_QS = /([?&](?:token|signature|sig|x-signature|x-amz-signature|x-amz-credential)=)[^&#\s]+/gi;
const clean = (v: unknown): unknown => {
  if (typeof v === "string") return v.replace(SIGNED_QS, "$1***");
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === "object")
    return Object.fromEntries(Object.entries(v).filter(([k]) => !SECRET_KEY.test(k)).map(([k, x]) => [k, clean(x)]));
  return v;
};

async function audit(w: WriteInput, mode: WriteMode, status: WriteResult["status"], resp: { code?: number | null; message?: string | null; requestId?: string | null } = {}) {
  const r = await db
    .prepare(
      `INSERT INTO ads_write_audit (brand_user_id, actor_user_id, actor_name, actor_role, platform, advertiser_id, object_type,
          object_id, object_name, action, before, after, warnings, request_path, request_body, mode, status,
          response_code, response_message, request_id, batch_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?, ?::text::jsonb, ?, ?, ?, ?, ?, ?)
       RETURNING id`
    )
    .get<{ id: number }>(
      w.bid, w.actor.id, w.actor.name, w.actor.role, w.platform, w.advertiserId, w.objectType, w.objectId, w.objectName,
      w.action, JSON.stringify(w.before ?? null), JSON.stringify(w.after ?? null), JSON.stringify(w.warnings ?? []),
      w.path, JSON.stringify(clean(w.body)), mode, status, resp.code ?? null, resp.message?.slice(0, 500) ?? null, resp.requestId ?? null,
      w.batchId ?? null
    );
  return Number(r?.id);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One live write per ad account at a time (waits up to ~12 s for the previous one). */
async function lockAdvertiser(adv: string): Promise<boolean> {
  for (let i = 0; i < 24; i++) {
    const got = await db
      .prepare(
        `INSERT INTO ads_write_locks (advertiser_id, until) VALUES (?, now() + interval '40 seconds')
         ON CONFLICT (advertiser_id) DO UPDATE SET until = EXCLUDED.until WHERE ads_write_locks.until < now()
         RETURNING advertiser_id`
      )
      .get(adv);
    if (got) return true;
    await sleep(500);
  }
  return false;
}
const unlockAdvertiser = (adv: string) =>
  db.prepare("DELETE FROM ads_write_locks WHERE advertiser_id = ?").run(adv).catch(() => null);

/** Run (or, in dry_run, rehearse) one write. The caller has already validated the change. */
export async function runWrite(w: WriteInput): Promise<WriteResult> {
  const request = { path: w.path, body: clean(w.body) };
  const gate = await writeGate(w.bid, w.platform);
  // A live brand sends only proven actions (LIVE_ACTIONS); any other is blocked, not rehearsed.
  if (gate.allowed && gate.mode === "live" && !gate.demo && !actionOpen(w.bid, writeKey(w), w.actor.role)) {
    gate.allowed = false;
    gate.reason = w.actor.role === "rule" ? RULE_NOT_OPEN : NOT_OPEN;
  }
  if (!gate.allowed) {
    const id = await audit(w, gate.mode, "blocked", { message: gate.reason });
    return { auditId: id, mode: gate.mode, status: "blocked", code: null, message: gate.reason, requestId: null, verified: null, request };
  }
  // Demo brands never reach TikTok, whatever the server mode.
  if (gate.mode === "dry_run" || gate.demo) {
    const id = await audit(w, "dry_run", "dry_run");
    return { auditId: id, mode: "dry_run", status: "dry_run", code: null, message: null, requestId: null, verified: null, request };
  }

  const conn = await db
    .prepare("SELECT access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ? AND NOT demo")
    .get<{ access_token_enc: string | null }>(w.bid);
  if (!conn?.access_token_enc) {
    const id = await audit(w, "live", "blocked", { message: "Tiada token" });
    return { auditId: id, mode: "live", status: "blocked", code: null, message: "Tiada token", requestId: null, verified: null, request };
  }
  const token = decryptToken(conn.access_token_enc);
  if (!(await lockAdvertiser(w.advertiserId))) {
    const msg = "Perubahan lain pada akaun ini sedang dihantar — cuba lagi sebentar.";
    const id = await audit(w, "live", "blocked", { message: msg });
    return { auditId: id, mode: "live", status: "blocked", code: null, message: msg, requestId: null, verified: null, request };
  }
  let status: WriteResult["status"] = "ok";
  let code: number | null = 0, message: string | null = "OK", requestId: string | null = null;
  let respData: any = null;
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await withTtContext(w.bid, "ui", 25_000, () =>
          ttFetchMeta(w.path, { token, method: "POST", body: w.body, timeoutMs: 20_000, bigIntSafe: true }));
        requestId = r.requestId;
        respData = r.data;
        if (attempt > 1) message = "OK (dicuba semula sekali selepas kod 41021)";
        break;
      } catch (e: any) {
        // 41021 = too many concurrent updates on this Smart+ object: TikTok asks to wait, then retry (once, same body).
        if (attempt === 1 && e instanceof TikTokError && e.code === RETRY_CODE && RETRY_PATH.test(w.path)) { await sleep(RETRY_WAIT_MS); continue; }
        throw e;
      }
    }
  } catch (e: any) {
    status = "error";
    code = e instanceof TikTokError ? e.code : null;
    message = String(e?.message || e).slice(0, 500);
    requestId = e instanceof TikTokError ? e.requestId : null;
  } finally {
    await unlockAdvertiser(w.advertiserId);
  }
  const id = await audit(w, "live", status, { code, message, requestId });
  // WP-02 (best-effort, after the audit): 40102 / 40104 / 40105 = the token; 40001 = no permission on this account.
  if (status === "error" && !w.attempt && code != null && (code === 40001 || code === 40102 || code === 40104 || code === 40105)) {
    const { accessLost } = await import("@/lib/accessAlerts");
    await accessLost(w.bid, "gmvmax", code === 40001 ? "scope" : "token",
      code === 40001 ? { subject: w.advertiserId, code, detail: `${w.path}: ${message ?? ""}` } : { code, detail: `${w.path}: ${message ?? ""}` });
  } else if (status === "ok") {
    const { accessRestored } = await import("@/lib/accessAlerts");
    await accessRestored(w.bid, "gmvmax", ["token"], [""]);
    await accessRestored(w.bid, "gmvmax", ["scope"], [w.advertiserId]);
  }
  let verified: unknown = null;
  if (status === "ok" && w.verify) {
    await sleep(1500);
    verified = await withTtContext(w.bid, "ui", 15_000, () => w.verify!(token, respData)).catch((e: any) => ({ error: String(e?.message || e).slice(0, 200) }));
    await db.prepare("UPDATE ads_write_audit SET verified = ?::text::jsonb WHERE id = ?").run(JSON.stringify(verified ?? null), id).catch(() => null);
  }
  return { auditId: id, mode: "live", status, code, message, requestId, verified, request };
}

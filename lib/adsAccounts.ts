import db from "@/lib/db";
import { TikTokError, getAdvertiserInfo, listAdvertisers, listGmvMaxStores, ttFetch } from "@/lib/tiktokAds";
import { HOME_CURRENCY, rateMap } from "@/lib/fx";

/**
 * List the ad accounts (and their GMV Max stores) a TikTok for Business token
 * can see, upsert them into the Sambungan picker, and record TikTok's actual
 * answer on the connection (accounts_info / accounts_error), so the UI can
 * tell a real "0 ad accounts" apart from an API error — "TikTok menolak: …".
 *
 * Which pairs are used is NOT picked by hand any more: every ad account whose
 * GMV Max store list contains the shop connected in Seller Center (same
 * shop_id) is linked — GMV Max available or not, since report reads work on
 * both. An account billing in another currency is linked only while the brand
 * has a fixed rate for it (Profile → Currency Convert); its figures are
 * converted to RM (lib/fx.ts). Pairs for other shops are never linked.
 *
 * Used by the OAuth callback, the "Semak semula akaun iklan" button, and the
 * cron (hourly) — via relinkAdAccounts() in tiktokSync, which also purges
 * unlinked pairs and back-fills newly linked ones.
 */
/** A display name without control characters (TikTok sometimes returns e.g. a backspace in an account name). */
const cleanName = (v: string | null) => (v == null ? v : v.replace(/[\u0000-\u001f\u007f]/g, "").trim() || v);

export type LinkStatus = "linked" | "other_shop" | "no_rate" | "no_store" | "no_shop" | "unknown";
export type AccountsResult = {
  advertisers: number; stores: number; linked: number; shops: number;
  newlyLinked: { advertiser_id: string; store_id: string }[]; unlinked: { advertiser_id: string; store_id: string }[];
  info: string; error: string | null;
  /**
   * Ad accounts in the Business Center(s) holding the brand's shop that this token cannot read —
   * i.e. left unticked on TikTok's consent page. Only known when the token may read the BC.
   */
  unticked: { id: string; name: string | null }[];
};

const why = (e: any) => {
  const m = String(e?.message || e).slice(0, 160);
  if (e instanceof TikTokError)
    return `${m} (kod ${e.code}${e.requestId ? `, request_id ${e.requestId}` : ""})`;
  return m;
};

/** Every page of a BC list read (page_size 50, at most 10 pages). */
async function bcPages(token: string, path: string, query: Record<string, unknown>): Promise<any[]> {
  const out: any[] = [];
  for (let page = 1; page <= 10; page++) {
    const d = await ttFetch(path, { token, bigIntSafe: true, timeoutMs: 15_000, query: { ...query, page, page_size: 50 } });
    const list = Array.isArray(d?.list) ? d.list : [];
    out.push(...list);
    const total = Number(d?.page_info?.total_page ?? 0);
    if (!list.length || list.length < 50 || (total && page >= total)) break;
  }
  return out;
}
const refusedErr = (e: unknown) =>
  e instanceof TikTokError && ([40001, 40002].includes(e.code) || /permission|not grant|authori[sz]/i.test(e.message));
const BC_EXTRA_MAX = 20;

/**
 * "Automatik masuk akaun baru": ad accounts in the brand's Business Centers that TikTok's authorised list
 * (advertiser/get) leaves out — typically one created or added to the BC after the brand connected
 * (QASTCADE, 20-12-2026: a host's GMV Max LIVE ran in such an account, so its spend never reached the report).
 * Each one is tried with a single read (/gmv_max/store/list/): if TikTok answers, this token can use it and it
 * is linked like any other — no reconnect. If TikTok refuses, only the owner can grant it → an "unauthorized"
 * alert (bell + Sambungan banner + Sambung semula). Needs the BC read scope (connections from 17-12-2026 on);
 * without it nothing changes (scanned = false). complete = every BC's account list was read, so alerts for
 * accounts no longer refused may be closed.
 */
export async function bcExtras(token: string, known: Set<string>): Promise<{
  scanned: boolean; complete: boolean; usable: { advertiser_id: string; advertiser_name: string }[];
  refused: { id: string; name: string | null; bc: string }[];
}> {
  let bcs: any[];
  try {
    bcs = await bcPages(token, "/bc/get/", {});
  } catch {
    return { scanned: false, complete: false, usable: [], refused: [] };
  }
  const usable: { advertiser_id: string; advertiser_name: string }[] = [];
  const refused: { id: string; name: string | null; bc: string }[] = [];
  const seen = new Set<string>();
  let complete = true;
  for (const b of bcs.slice(0, 5)) {
    const bcId = String(b?.bc_info?.bc_id ?? b?.bc_id ?? "");
    if (!/^\d{5,25}$/.test(bcId)) continue;
    let assets: any[];
    try {
      assets = await bcPages(token, "/bc/asset/get/", { bc_id: bcId, asset_type: "ADVERTISER" });
    } catch {
      complete = false;
      continue;
    }
    for (const x of assets) {
      const id = String(x?.asset_id ?? x?.advertiser_id ?? "");
      if (!/^\d{5,25}$/.test(id) || known.has(id) || seen.has(id)) continue;
      if (seen.size >= BC_EXTRA_MAX) { complete = false; break; }
      seen.add(id);
      const name = String(x?.asset_name ?? x?.advertiser_name ?? "").trim() || null;
      const status = String(x?.advertiser_status ?? x?.status ?? "").toUpperCase();
      try {
        await listGmvMaxStores(token, id);
        usable.push({ advertiser_id: id, advertiser_name: name ?? id });
      } catch (e) {
        if (!refusedErr(e)) { complete = false; continue; } // rate limit / network: proves nothing
        // A closed / disabled account in the BC is not worth an alert.
        if (!status || status.includes("ENABLE")) refused.push({ id, name, bc: bcId });
      }
    }
  }
  return { scanned: true, complete, usable, refused };
}

export async function refreshAdAccounts(bid: number, token: string, fallbackIds: string[] = []): Promise<AccountsResult> {
  const errors: string[] = [];
  let advertisers: { advertiser_id: string; advertiser_name: string }[] = [];
  let info: string;
  let listed = false;
  try {
    const r = await listAdvertisers(token);
    advertisers = r.list;
    listed = true;
    info = `advertiser/get: ${r.list.length} akaun iklan${r.requestId ? ` (request_id ${r.requestId})` : ""}`;
  } catch (e: any) {
    errors.push(`TikTok menolak senarai akaun iklan: ${why(e)}`);
    // The token response also names the authorised advertisers — use them if listing failed.
    advertisers = fallbackIds.map((id) => ({ advertiser_id: id, advertiser_name: id }));
    info = `advertiser/get gagal; ${fallbackIds.length} ID akaun dari token`;
  }
  // Business Center accounts missing from that list: linked when readable, else alerted (bcExtras).
  const extra = listed ? await bcExtras(token, new Set(advertisers.map((a) => a.advertiser_id))).catch(() => null) : null;
  if (extra?.usable.length) {
    advertisers = [...advertisers, ...extra.usable];
    info += ` · +${extra.usable.length} dari Business Center`;
  }

  const pairs: { adv: string; advName: string; store: string; storeName: string | null; ok: boolean; bc: string | null }[] = [];
  for (const a of advertisers.slice(0, 30)) {
    let stores: Awaited<ReturnType<typeof listGmvMaxStores>> = [];
    try {
      stores = await listGmvMaxStores(token, a.advertiser_id);
    } catch (e: any) {
      errors.push(`Senarai kedai GMV Max (${a.advertiser_name}): ${why(e)}`);
    }
    if (stores.length === 0)
      pairs.push({ adv: a.advertiser_id, advName: a.advertiser_name, store: "", storeName: null, ok: false, bc: null });
    for (const s of stores)
      pairs.push({ adv: a.advertiser_id, advName: a.advertiser_name, store: s.store_id, storeName: s.store_name, ok: s.is_gmv_max_available,
        bc: s.store_authorized_bc_id });
  }
  const stores = pairs.filter((p) => p.store).length;

  // Each ad account's own timezone + billing currency.
  let meta = new Map<string, { timezone: string | null; currency: string | null }>();
  if (advertisers.length) {
    try {
      meta = await getAdvertiserInfo(token, advertisers.map((a) => a.advertiser_id));
    } catch (e: any) {
      errors.push(`Zon waktu / mata wang akaun iklan: ${why(e)}`);
    }
  }
  // The shop(s) connected in Seller Center decide which pairs are linked.
  const shops = new Set(
    (await db
      .prepare(
        `SELECT s.shop_id FROM tiktok_shop_shops s
           JOIN tiktok_shop_connections c ON c.brand_user_id = s.brand_user_id AND c.revoked_at IS NULL AND NOT c.demo
          WHERE s.brand_user_id = ? AND s.selected`
      )
      .all<{ shop_id: string }>(bid)).map((r) => String(r.shop_id))
  );
  const rates = await rateMap(bid);
  const before = new Map(
    (await db
      .prepare("SELECT advertiser_id, store_id, selected FROM tiktok_ads_links WHERE brand_user_id = ?")
      .all<{ advertiser_id: string; store_id: string; selected: boolean }>(bid)).map((r) => [`${r.advertiser_id}|${r.store_id}`, r.selected])
  );

  let linked = 0;
  const newlyLinked: { advertiser_id: string; store_id: string }[] = [];
  let unticked: { id: string; name: string | null }[] = [];
  const unlinked: { advertiser_id: string; store_id: string }[] = [];
  for (const p of pairs) {
    const m = meta.get(p.adv);
    const cur = m?.currency ?? null;
    const was = before.get(`${p.adv}|${p.store}`) ?? false;
    let status: LinkStatus;
    let selected: boolean;
    if (!p.store) { status = "no_store"; selected = false; }
    // No shop to match against (yet): change nothing, so a brief Seller Center gap never drops data.
    else if (!shops.size) { status = "no_shop"; selected = was; }
    else if (!shops.has(p.store)) { status = "other_shop"; selected = false; }
    else if (!cur) { status = "unknown"; selected = was; }
    else if (cur === HOME_CURRENCY || rates.has(cur)) { status = "linked"; selected = true; }
    else { status = "no_rate"; selected = false; }
    if (selected) linked++;
    if (selected && !was) newlyLinked.push({ advertiser_id: p.adv, store_id: p.store });
    if (!selected && was) unlinked.push({ advertiser_id: p.adv, store_id: p.store });
    await db
      .prepare(
        `INSERT INTO tiktok_ads_links (brand_user_id, advertiser_id, advertiser_name, store_id, store_name, gmv_max_available,
                                       selected, timezone, currency, link_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (brand_user_id, advertiser_id, store_id) DO UPDATE
           SET advertiser_name = EXCLUDED.advertiser_name, store_name = EXCLUDED.store_name,
               gmv_max_available = EXCLUDED.gmv_max_available, selected = EXCLUDED.selected,
               timezone = COALESCE(EXCLUDED.timezone, tiktok_ads_links.timezone),
               currency = COALESCE(EXCLUDED.currency, tiktok_ads_links.currency), link_status = EXCLUDED.link_status`
      )
      // TikTok names can carry control characters (one showed as \\b in a picker): stored clean.
      .run(bid, p.adv, cleanName(p.advName), p.store, cleanName(p.storeName), p.ok, selected, m?.timezone ?? null, cur, status);
  }
  if (advertisers.length) info += ` · ${stores} kedai GMV Max · ${linked} dipadankan dengan kedai anda`;

  // WP-02: a counted ad account (GMV Max or TTAM) missing from TikTok's authorised list has lost access.
  // Flag it (history stays counted) and tell the brand once; an account that comes back is cleared.
  // Only when the list itself was read (a failed listing proves nothing).
  if (listed) {
    const ids = advertisers.map((a) => a.advertiser_id);
    const lost = await db
      .prepare(
        `UPDATE tiktok_ads_links SET access_lost_at = now()
          WHERE brand_user_id = ? AND access_lost_at IS NULL AND (selected OR ttam_linked) AND NOT (advertiser_id = ANY(?::text[]))
          RETURNING advertiser_id, advertiser_name`
      )
      .all<{ advertiser_id: string; advertiser_name: string | null }>(bid, ids);
    await db
      .prepare("UPDATE tiktok_ads_links SET access_lost_at = NULL WHERE brand_user_id = ? AND access_lost_at IS NOT NULL AND advertiser_id = ANY(?::text[])")
      .run(bid, ids);
    const { accessRestored, accountsLost } = await import("@/lib/accessAlerts");
    await accessRestored(bid, "gmvmax", ["account"], ids);
    const uniq = new Map(lost.map((l) => [l.advertiser_id, { id: l.advertiser_id, name: l.advertiser_name }]));
    if (uniq.size) await accountsLost(bid, [...uniq.values()]);
    if (extra?.scanned) {
      // Alert only for the Business Center(s) that hold the brand's own shop (an agency BC also holds other
      // clients' accounts), and only for accounts that APPEAR after the first scan — the first one is the
      // baseline, so accounts left unticked on purpose never raise a banner. Open ones stay open until granted.
      const shopBcs = new Set(pairs.filter((p) => p.store && shops.has(p.store) && p.bc).map((p) => p.bc as string));
      const inScope = extra.refused.filter((a) => !shopBcs.size || shopBcs.has(a.bc));
      unticked = inScope.map((a) => ({ id: a.id, name: a.name }));
      const prev = (await db.prepare("SELECT bc_seen FROM tiktok_ads_connections WHERE brand_user_id = ?")
        .get<{ bc_seen: string[] | null }>(bid))?.bc_seen ?? null;
      const open = new Set((await db
        .prepare("SELECT subject FROM brand_access_alerts WHERE brand_user_id = ? AND source = 'gmvmax' AND kind = 'unauthorized' AND resolved_at IS NULL")
        .all<{ subject: string }>(bid)).map((r) => r.subject));
      const alert = prev ? inScope.filter((a) => !prev.includes(a.id) || open.has(a.id)) : [];
      const { unauthorizedAccounts } = await import("@/lib/accessAlerts");
      await unauthorizedAccounts(bid, alert, extra.complete);
      const seenIds = [...new Set([...(prev ?? []), ...ids, ...extra.refused.map((a) => a.id)])].slice(-1000);
      await db.prepare("UPDATE tiktok_ads_connections SET bc_seen = ?::text[] WHERE brand_user_id = ?").run(seenIds, bid);
    }
  }

  const error = errors.length ? [...new Set(errors)].join(" · ").slice(0, 500) : null;
  await db
    .prepare(
      `UPDATE tiktok_ads_connections SET accounts_checked_at = now(), accounts_info = ?, accounts_error = ?
        WHERE brand_user_id = ?`
    )
    .run(info.slice(0, 300), error, bid);
  return { advertisers: advertisers.length, stores, linked, shops: shops.size, newlyLinked, unlinked, info, error, unticked };
}

/**
 * "Akaun iklan tanpa kedai (TTAM sahaja)": the ad accounts this token sees that match no TikTok
 * Shop (no GMV Max store, or another shop's). TTAM ads need no shop, so the brand ticks the ones
 * to use: they feed the TTAM tabs (Iklan TTAM report, Kempen TTAM) and are never part of the
 * GMV Max pages. GMV Max linking stays matched by shop ID (refreshAdAccounts).
 */
export type TtamCandidate = {
  advertiser_id: string; advertiser_name: string | null; currency: string | null; timezone: string | null;
  linked: boolean; history_done: boolean;
};
export async function ttamCandidates(bid: number): Promise<TtamCandidate[]> {
  return db
    .prepare(
      `SELECT advertiser_id, MAX(advertiser_name) AS advertiser_name, MAX(currency) AS currency, MAX(timezone) AS timezone,
              bool_or(ttam_linked) AS linked, bool_and(ttam_history_done) AS history_done
         FROM tiktok_ads_links WHERE brand_user_id = ?
        GROUP BY advertiser_id
       HAVING NOT bool_or(selected AND store_id <> '')
        ORDER BY MAX(advertiser_name), advertiser_id`
    )
    .all<TtamCandidate>(bid);
}

/**
 * Set which candidates are linked (ids = the ticked ones; anything else is unticked). Returns
 * the change. An unticked account loses its synced TTAM rows (unless the shop also links it);
 * a newly ticked one gets its 90-day TTAM history on the next sync.
 */
export async function setTtamLinks(bid: number, ids: string[]): Promise<{ linked: string[]; unlinked: string[] }> {
  const cands = await ttamCandidates(bid);
  const want = new Set(ids.map(String));
  const linked: string[] = [], unlinked: string[] = [];
  for (const c of cands) {
    const on = want.has(c.advertiser_id);
    if (on === c.linked) continue;
    await db
      .prepare(
        `UPDATE tiktok_ads_links SET ttam_linked = ?, ttam_history_done = CASE WHEN ? THEN false ELSE ttam_history_done END
          WHERE brand_user_id = ? AND advertiser_id = ?`
      )
      .run(on, on, bid, c.advertiser_id);
    (on ? linked : unlinked).push(c.advertiser_id);
    if (!on) {
      const keep = await db
        .prepare("SELECT 1 AS x FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? AND selected LIMIT 1")
        .get(bid, c.advertiser_id);
      if (!keep) await db.prepare("DELETE FROM tiktok_ttam_daily WHERE brand_user_id = ? AND advertiser_id = ?").run(bid, c.advertiser_id);
    }
  }
  return { linked, unlinked };
}

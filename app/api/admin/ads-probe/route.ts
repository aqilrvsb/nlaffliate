import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { getSetting } from "@/lib/settings";
import { TikTokError, decryptToken, getGmvMaxIdentities, integratedAll, listAdvertisers, listGmvMaxStores, reportAll, ttFetchMeta } from "@/lib/tiktokAds";
import { bcAccounts, bcList } from "@/lib/adsBc";
import { withTtContext } from "@/lib/ttLimit";
import { LIVE_ACTIONS, adsWriteMode, allBrandsLive, extraActions, liveBrands, testBrands } from "@/lib/adsWrite";
import { freshenForRule, gapDryRun, seedCreBacklog, type FreshNeed } from "@/lib/tiktokSync";
import { createContext, listProducts, listStores, productPage } from "@/lib/adsCreate";
import { unsyncedCampaigns } from "@/lib/adsControl";
import { bcExtras } from "@/lib/adsAccounts";
import { csvText, parseChangelog, shapeOf } from "@/lib/adsChangelog";
import { amt, int, shopFetch, ShopError } from "@/lib/tiktokShop";
import { accountProducts, pullCreatorProducts } from "@/lib/shopCreatorProducts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Shape of a response without its values: keys, array lengths, first item's keys (no data, no secrets). */
function shape(v: any, depth = 0): any {
  if (Array.isArray(v)) return v.length ? [`len ${v.length}`, shape(v[0], depth + 1)] : ["len 0"];
  if (v && typeof v === "object") {
    if (depth > 3) return "{…}";
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x, depth + 1)]));
  }
  return typeof v;
}

/**
 * Admin only, READ only: runs the GMV Max / Smart+ / balance read endpoints once with a brand's
 * stored ads token and reports per endpoint ok / TikTok code + message + the response SHAPE (keys
 * only), to see which reads the token's scopes allow. ?brand=112[&values=1 for the first
 * campaign's own fields: name / status / budget / ROI only]. &set=create[&bc=<BC id>]: account state, identities,
 * Spark posts, pixels and (with bc) balance reads for a first TTAM ad. Auth: admin session or the cron secret.
 */
export async function GET(req: Request) {
  // Admin session, or the cron secret (server-side checks from the ops scripts).
  const given = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const secrets = [process.env.CRON_SECRET, await getSetting("cron_secret")].filter((x): x is string => !!x && x.length >= 16);
  const u = await getRealSession();
  if (!(given && secrets.includes(given)) && (!u || u.role !== "admin"))
    return NextResponse.json({ error: "Admin only." }, { status: 403 });
  const url = new URL(req.url);
  const bid = Number(url.searchParams.get("brand"));

  // ?set=writecfg: the ads-write switches as the server sees them (mode, live / test brand ids, extra opened keys).
  // Brand ids and action names only (no secrets). READ only, no TikTok call.
  if (url.searchParams.get("set") === "writecfg") {
    return NextResponse.json({
      mode: adsWriteMode(), all_live: allBrandsLive(), live_brands: liveBrands(), test_brands: testBrands(), extra_actions: extraActions(),
      live_actions: Object.keys(LIVE_ACTIONS).length,
    });
  }

  // ?set=liveprod[&lives=id1,id2]: which products sold in each LIVE — Shop Analytics 202512
  // products_performance and the older 202309 live_rooms product_stats — for up to 5 of the brand's
  // LIVEs (default: the top 5 by GMV of the last 2 days, one per account). Uses the SHOP token (no ads
  // token needed). READ only; product names + GMV / units / impressions / clicks (no buyer data exists here).
  if (url.searchParams.get("set") === "liveprod") {
    const sc = await db
      .prepare("SELECT access_token_enc FROM tiktok_shop_connections WHERE brand_user_id = ? AND NOT demo")
      .get<{ access_token_enc: string | null }>(bid);
    const shop = await db
      .prepare("SELECT shop_id, cipher FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1")
      .get<{ shop_id: string; cipher: string }>(bid);
    if (!sc?.access_token_enc || !shop) return NextResponse.json({ error: "No shop token / shop." }, { status: 404 });
    const stoken = decryptToken(sc.access_token_enc);
    const asked = (url.searchParams.get("lives") ?? "").split(",").map((x) => x.trim()).filter((x) => /^\d{5,25}$/.test(x)).slice(0, 5);
    type L = { live_id: string; acc: string | null; account_type: string | null; gmv: number; start: string | null; ended: boolean };
    const lives = asked.length
      ? await db
          .prepare(
            `SELECT live_id, creator_username AS acc, account_type, gmv::float8 AS gmv,
                    to_char(started_at, 'YYYY-MM-DD HH24:MI') AS start, (ended_at IS NOT NULL) AS ended
               FROM tiktok_shop_lives WHERE brand_user_id = ? AND NOT demo AND live_id = ANY(?::text[])`
          )
          .all<L>(bid, asked)
      : await db
          .prepare(
            `SELECT * FROM (SELECT DISTINCT ON (creator_username) live_id, creator_username AS acc, account_type,
                    gmv::float8 AS gmv, to_char(started_at, 'YYYY-MM-DD HH24:MI') AS start, (ended_at IS NOT NULL) AS ended
               FROM tiktok_shop_lives WHERE brand_user_id = ? AND NOT demo AND stat_date >= CURRENT_DATE - 2
              ORDER BY creator_username, gmv DESC NULLS LAST) x ORDER BY gmv DESC NULLS LAST LIMIT 5`
          )
          .all<L>(bid);
    const call = async (path: string, query: Record<string, unknown>) => {
      try {
        return { ok: true as const, data: await shopFetch(path, { token: stoken, cipher: shop.cipher, query, timeoutMs: 15_000 }) };
      } catch (e: any) {
        return { ok: false as const, code: e instanceof ShopError ? e.code : null, message: String(e?.message || e).slice(0, 200) };
      }
    };
    const res = await withTtContext(bid, "ui", 55_000, async () => {
      const rows: unknown[] = [];
      for (const l of lives) {
        const a = await call(`/analytics/202512/shop/${encodeURIComponent(l.live_id)}/products_performance`, { currency: "LOCAL" });
        // 202309 is creator-side: TikTok answers 36009004 ("shop_cipher not required"), which the limiter counts
        // as a rate limit and cools the shop for a minute — only on &old=1.
        const b = url.searchParams.get("old") === "1"
          ? await call(`/analytics/202309/live_rooms/${encodeURIComponent(l.live_id)}/product_stats`, {})
          : { ok: false as const, code: null, message: "skipped" };
        const ap = a.ok ? ((a.data as any)?.products ?? []) : [];
        const bp = b.ok ? ((b.data as any)?.product_stats ?? []) : [];
        rows.push({
          ...l,
          v202512: a.ok
            ? { ok: true, n: ap.length, sum_gmv: Math.round(ap.reduce((s: number, p: any) => s + amt(p?.sales?.direct_gmv), 0) * 100) / 100,
                products: ap.slice(0, 8).map((p: any) => ({ id: String(p?.id ?? ""), name: String(p?.name ?? "").slice(0, 60),
                  gmv: amt(p?.sales?.direct_gmv), items: int(p?.sales?.items_sold), impressions: int(p?.traffic?.product_impressions),
                  clicks: int(p?.traffic?.produt_clicks) })) }
            : a,
          v202309: b.ok
            ? { ok: true, n: bp.length, products: bp.slice(0, 8).map((p: any) => ({ id: String(p?.product_id ?? ""),
                  name: String(p?.product_name ?? "").slice(0, 60), gmv: amt(p?.local_gmv), exposure: int(p?.exposure_count), is_live: !!p?.is_live })) }
            : b,
        });
      }
      return rows;
    });
    return NextResponse.json({ shop_id: shop.shop_id, lives: res });
  }

  // ?set=aireport&ep=catalog|rules|campaigns|options|validate|query[&body=<JSON>&page_size=&page_token=]: the Shop
  // AI Report API 202611 (/analytics/202611/ai_report/*), with the SHOP token; body = the POST JSON for options /
  // validate / query. READ only (Analytics); the raw TikTok answer, capped at 60 KB.
  // ?set=cpull[&write=1]: the learned "Produk" per account (lib/shopCreatorProducts); write=1 first pulls the last
  // 7 days of LIVE GMV by account × product from the AI Report (writes tiktok_shop_creator_products only).
  if (url.searchParams.get("set") === "cpull") {
    let pulled: unknown = null;
    if (url.searchParams.get("write") === "1") {
      const sc = await db
        .prepare("SELECT access_token_enc FROM tiktok_shop_connections WHERE brand_user_id = ? AND NOT demo")
        .get<{ access_token_enc: string | null }>(bid);
      const shop = await db
        .prepare("SELECT cipher FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1")
        .get<{ cipher: string }>(bid);
      if (!sc?.access_token_enc || !shop) return NextResponse.json({ error: "No shop token / shop." }, { status: 404 });
      pulled = await withTtContext(bid, "ui", 55_000, () =>
        pullCreatorProducts({ bid, token: decryptToken(sc.access_token_enc!), cipher: shop.cipher })
          .then((n) => ({ ok: true, rows: n }), (e: any) => ({ ok: false, code: e instanceof ShopError ? e.code : null, message: String(e?.message || e).slice(0, 300) })));
    }
    return NextResponse.json({ pulled, products: Object.fromEntries(await accountProducts(bid)) });
  }

  // ?set=shopget&path=/analytics/<6 digits>/...&q=<json>: one READ-only GET against a Shop Analytics path
  // (Bestsellers, Search rankings, Promotions, Shop ranking...) with the brand's shop token — to learn a
  // new endpoint's real answer before building on it. GET only; the path must stay under /analytics/.
  if (url.searchParams.get("set") === "shopget") {
    const path = url.searchParams.get("path") ?? "";
    if (!/^\/analytics\/20\d{4}\/[a-z0-9_\/]{3,120}$/.test(path)) return NextResponse.json({ error: "path?" }, { status: 400 });
    let q: Record<string, unknown> = {};
    try { q = JSON.parse((url.searchParams.get("q") ?? "{}").slice(0, 2000)); } catch { return NextResponse.json({ error: "q: bad JSON" }, { status: 400 }); }
    const sc = await db
      .prepare("SELECT access_token_enc FROM tiktok_shop_connections WHERE brand_user_id = ? AND NOT demo")
      .get<{ access_token_enc: string | null }>(bid);
    const shop = await db
      .prepare("SELECT cipher FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1")
      .get<{ cipher: string }>(bid);
    if (!sc?.access_token_enc || !shop) return NextResponse.json({ error: "No shop token / shop." }, { status: 404 });
    const r = await withTtContext(bid, "ui", 50_000, async () => {
      try {
        return { ok: true, data: await shopFetch(path, { token: decryptToken(sc.access_token_enc!), cipher: shop.cipher, query: q, timeoutMs: 30_000 }) };
      } catch (e: any) {
        return { ok: false, code: e instanceof ShopError ? e.code : null, message: String(e?.message || e).slice(0, 400) };
      }
    });
    const txt = JSON.stringify(r);
    return NextResponse.json(txt.length > 60_000 ? { ok: r.ok, truncated: true, head: txt.slice(0, 60_000) } : r);
  }

  if (url.searchParams.get("set") === "aireport") {
    const EPS: Record<string, { path: string; post: boolean }> = {
      catalog: { path: "catalog", post: false }, rules: { path: "rules", post: false }, campaigns: { path: "campaigns", post: false },
      options: { path: "dimension_options/search", post: true }, validate: { path: "query_config/validate", post: true },
      query: { path: "data/query", post: true },
    };
    const ep = EPS[url.searchParams.get("ep") ?? ""];
    if (!ep) return NextResponse.json({ error: "ep?" }, { status: 400 });
    const sc = await db
      .prepare("SELECT access_token_enc FROM tiktok_shop_connections WHERE brand_user_id = ? AND NOT demo")
      .get<{ access_token_enc: string | null }>(bid);
    const shop = await db
      .prepare("SELECT shop_id, cipher FROM tiktok_shop_shops WHERE brand_user_id = ? AND selected LIMIT 1")
      .get<{ shop_id: string; cipher: string }>(bid);
    if (!sc?.access_token_enc || !shop) return NextResponse.json({ error: "No shop token / shop." }, { status: 404 });
    let body: unknown;
    if (ep.post) {
      try { body = JSON.parse((url.searchParams.get("body") ?? "{}").slice(0, 4000)); } catch { return NextResponse.json({ error: "body: bad JSON" }, { status: 400 }); }
    }
    const query: Record<string, unknown> = {};
    for (const k of ["page_size", "page_token"]) if (url.searchParams.get(k)) query[k] = String(url.searchParams.get(k)).slice(0, 300);
    const r = await withTtContext(bid, "ui", 50_000, async () => {
      try {
        return { ok: true, data: await shopFetch(`/analytics/202611/ai_report/${ep.path}`, { token: decryptToken(sc.access_token_enc!), cipher: shop.cipher, query, body, timeoutMs: 30_000 }) };
      } catch (e: any) {
        return { ok: false, code: e instanceof ShopError ? e.code : null, message: String(e?.message || e).slice(0, 400) };
      }
    });
    const txt = JSON.stringify(r);
    return NextResponse.json(txt.length > 60_000 ? { ok: r.ok, truncated: true, head: txt.slice(0, 60_000) } : r);
  }

  const conn = await db
    .prepare("SELECT access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ? AND NOT demo")
    .get<{ access_token_enc: string | null }>(bid);
  if (!conn?.access_token_enc) return NextResponse.json({ error: "No ads token." }, { status: 404 });
  const token = decryptToken(conn.access_token_enc);
  const link = await db
    .prepare(
      `SELECT l.advertiser_id, l.store_id FROM tiktok_ads_links l
        WHERE l.brand_user_id = ? AND l.selected AND l.store_id <> ''
        ORDER BY (SELECT COALESCE(SUM(cost), 0) FROM tiktok_gmv_campaign_daily d
                   WHERE d.brand_user_id = l.brand_user_id AND d.advertiser_id = l.advertiser_id
                     AND d.stat_date >= CURRENT_DATE - 7) DESC LIMIT 1`
    )
    .get<{ advertiser_id: string; store_id: string }>(bid);
  // No shop-matched account (e.g. a TTAM-only brand): probe its TTAM-only / first listed account;
  // the store-bound reads are skipped.
  const any = link ?? await db
    .prepare("SELECT advertiser_id, '' AS store_id FROM tiktok_ads_links WHERE brand_user_id = ? ORDER BY ttam_linked DESC, advertiser_id LIMIT 1")
    .get<{ advertiser_id: string; store_id: string }>(bid);
  if (!any) return NextResponse.json({ error: "No linked ad account." }, { status: 404 });
  const adv = any.advertiser_id, store = any.store_id;

  const out: Record<string, unknown> = { advertiser_id: adv, store_id: store };
  const run = async (name: string, path: string, query: Record<string, unknown>) => {
    try {
      const r = await ttFetchMeta(path, { token, query, bigIntSafe: true, timeoutMs: 15_000 });
      out[name] = { ok: true, request_id: r.requestId, shape: shape(r.data) };
      return r.data;
    } catch (e: any) {
      out[name] = { ok: false, code: e instanceof TikTokError ? e.code : null, message: String(e?.message || e).slice(0, 200),
        request_id: e instanceof TikTokError ? e.requestId : null };
      return null;
    }
  };

  // ?set=gapdry[&chunk=0]: what the gap re-pull would do for this brand with NOTHING written — every pair's action,
  // the never-held pairs' cost checks, the chunks left — then (unless chunk=0) one chunk (rows counted per table)
  // and the same chunk with the campaign step made to fail, to show the cursor stays (lib/tiktokSync gapDryRun). READ only.
  // ?set=creseed: seed this brand's creative backlog (item B) — DB only, no TikTok call; pair-days added + the queue.
  if (url.searchParams.get("set") === "creseed") {
    const added = await seedCreBacklog(bid);
    const by = await db
      .prepare("SELECT status, COUNT(*)::int AS n, to_char(MIN(stat_date), 'YYYY-MM-DD') AS first FROM tiktok_cre_backlog WHERE brand_user_id = ? GROUP BY 1 ORDER BY 1")
      .all<{ status: string; n: number; first: string }>(bid);
    return NextResponse.json({ brand: bid, added, backlog: by });
  }

  if (url.searchParams.get("set") === "gapdry") {
    const res = await withTtContext(bid, "history", 56_000, () => gapDryRun(bid, token, 50_000, { chunk: url.searchParams.get("chunk") !== "0" }))
      .catch((e: any) => ({ error: String(e?.message || e).slice(0, 300) }));
    return NextResponse.json(res);
  }

  // ?set=advscan[&since=YYYY-MM-DD&kw=regex]: which ad accounts the token can see vs the Business Centers' ad accounts,
  // each authorized account's GMV Max shops, and its LIVE GMV Max campaigns created since <since> or named <kw>
  // (+ the identity on each hit) — to find a campaign that runs outside the linked accounts. READ only; names/ids only.
  if (url.searchParams.get("set") === "advscan") {
    const since = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("since") ?? "") ? url.searchParams.get("since")! : "2026-12-18";
    const kwRaw = (url.searchParams.get("kw") ?? "inspir|sihat").slice(0, 60);
    const kw = new RegExp(kwRaw.replace(/[^a-z0-9|_ ]/gi, ""), "i");
    const res = await withTtContext(bid, "ui", 55_000, async () => {
      const t0 = Date.now();
      const auth = (await listAdvertisers(token)).list;
      const ids = new Set(auth.map((a) => a.advertiser_id));
      const bcs: unknown[] = [];
      try {
        for (const b of (await bcList(bid)).bcs) {
          const accs = await bcAccounts(bid, b.bc_id).catch((e) => { bcs.push({ bc_id: b.bc_id, name: b.name, error: String(e?.message || e).slice(0, 120) }); return null; });
          if (accs) bcs.push({ bc_id: b.bc_id, name: b.name, role: b.role, accounts: accs.length,
            not_authorized: accs.filter((x) => !ids.has(x.advertiser_id)).map((x) => ({ id: x.advertiser_id, name: x.name, status: x.status, role: x.role })) });
        }
      } catch (e: any) { bcs.push({ error: String(e?.message || e).slice(0, 160) }); }
      const accounts: unknown[] = [];
      for (const a of auth) {
        if (Date.now() - t0 > 48_000) { accounts.push({ id: a.advertiser_id, skipped: "time" }); continue; }
        const row: Record<string, unknown> = { id: a.advertiser_id, name: a.advertiser_name };
        try {
          row.stores = (await listGmvMaxStores(token, a.advertiser_id)).map((s) => `${s.store_id}${s.is_gmv_max_available ? "" : " (no gmv max)"}`);
        } catch (e: any) { row.stores_error = String(e?.message || e).slice(0, 100); }
        try {
          let page = 1, total = 0, enabled = 0;
          const hits: any[] = [];
          for (;;) {
            const r = await ttFetchMeta("/gmv_max/campaign/get/", { token, bigIntSafe: true, timeoutMs: 15_000,
              query: { advertiser_id: a.advertiser_id, filtering: { gmv_max_promotion_types: ["LIVE_GMV_MAX"] }, page, page_size: 100 } });
            const list: any[] = Array.isArray(r.data?.list) ? r.data.list : [];
            total += list.length;
            for (const c of list) {
              if (String(c?.operation_status) === "ENABLE") enabled++;
              if (String(c?.create_time ?? "") >= since || kw.test(String(c?.campaign_name ?? ""))) hits.push(c);
            }
            if (!list.length || page >= Number(r.data?.page_info?.total_page ?? 1) || page >= 5) break;
            page++;
          }
          row.live_campaigns = total; row.enabled = enabled;
          row.hits = [];
          for (const c of hits.slice(0, 8)) {
            const h: Record<string, unknown> = { campaign_id: String(c.campaign_id), name: c.campaign_name ?? null, status: c.operation_status ?? null,
              secondary: c.secondary_status ?? null, created: c.create_time ?? null };
            try {
              const i = await ttFetchMeta("/campaign/gmv_max/info/", { token, bigIntSafe: true, timeoutMs: 15_000, query: { advertiser_id: a.advertiser_id, campaign_id: String(c.campaign_id) } });
              const d: any = i.data ?? {};
              h.store_id = d.store_id ?? null; h.budget = d.budget ?? null; h.roas_bid = d.roas_bid ?? null;
              h.identities = (Array.isArray(d.identity_list) ? d.identity_list : []).map((x: any) => ({
                type: x?.identity_type ?? null, id: x?.identity_id ?? null,
                name: x?.display_name ?? x?.user_name ?? x?.identity_name ?? x?.username ?? null }));
            } catch (e: any) { h.info_error = String(e?.message || e).slice(0, 100); }
            (row.hits as unknown[]).push(h);
          }
          if (hits.length > 8) row.more_hits = hits.length - 8;
        } catch (e: any) { row.campaigns_error = String(e?.message || e).slice(0, 120); }
        accounts.push(row);
      }
      return { since, kw: kwRaw, authorized: auth.length, bcs, accounts, ms: Date.now() - t0 };
    });
    return NextResponse.json(res);
  }

  // ?set=prodpage[&kw=word]: WP-18 paged / searched /store/product/get/ — counts only (page sizes, totals, whether
  // every keyword hit contains the word, exact-SPU lookup), plus how many campaigns TikTok lists that reports lack. READ only.
  // ?set=vbo[&pixel=<id>&event=<OPTIMIZATION_EVENT>]: WP-22 — the pixels' events (names + value-related fields only) and
  // TikTok's VBO eligibility (/tool/vbo_status/) for Smart+ Sales-Website with that pixel + event. READ only.
  if (url.searchParams.get("set") === "vbo") {
    const px = await run("pixels", "/pixel/list/", { advertiser_id: adv, page: 1, page_size: 20 });
    const pixels = (Array.isArray(px?.pixels) ? px.pixels : []).map((p: any) => ({
      pixel_id: String(p?.pixel_id ?? ""), events: (Array.isArray(p?.events) ? p.events : []).map((e: any) => {
        const keep: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(e ?? {})) if (typeof v !== "object" && !/code|name/i.test(k)) keep[k] = v;
        return keep;
      }),
    }));
    out.pixel_list = pixels;
    const pixel = url.searchParams.get("pixel") || pixels[0]?.pixel_id || "";
    const event = url.searchParams.get("event") || "SHOPPING";
    for (const automation of ["UPGRADED_SMART_PLUS", "MANUAL"]) {
      try {
        const r = await ttFetchMeta("/tool/vbo_status/", { token, bigIntSafe: true, timeoutMs: 15_000, query: {
          advertiser_id: adv, objective_type: "WEB_CONVERSIONS", promotion_type: "WEBSITE", placements: ["PLACEMENT_TIKTOK"],
          pixel_id: pixel, optimization_event: event, campaign_automation_type: automation, budget_optimize_on: false } });
        out[`vbo_${automation}`] = { ok: true, request_id: r.requestId, data: r.data };
      } catch (e: any) {
        out[`vbo_${automation}`] = { ok: false, code: e instanceof TikTokError ? e.code : null, message: String(e?.message || e).slice(0, 300),
          request_id: e instanceof TikTokError ? e.requestId : null };
      }
    }
    return NextResponse.json(out);
  }

  // ?set=prodfree: for each linked GMV Max account of the brand, whether a Product GMV Max campaign can be made
  // (usable store + products not in another campaign): product counts on the first 3 pages (best sellers first) and
  // the top 5 usable products (SPU, title, sales). READ only, to pick a brand for a supervised create test.
  if (url.searchParams.get("set") === "prodfree") {
    const advs = await db
      .prepare("SELECT advertiser_id, advertiser_name FROM tiktok_ads_links WHERE brand_user_id = ? AND selected AND gmv_max_available ORDER BY advertiser_id")
      .all<{ advertiser_id: string; advertiser_name: string | null }>(bid);
    const accounts: Record<string, unknown>[] = [];
    for (const a of advs.slice(0, 4)) {
      const row: Record<string, unknown> = { advertiser_id: a.advertiser_id, name: a.advertiser_name };
      try {
        const got = await createContext(bid, a.advertiser_id);
        row.source = got?.ctx.source ?? null;
        if (got && got.ctx.source !== "none") {
          const stores = await listStores(bid, a.advertiser_id, got.conn, got.link);
          row.stores = stores.map((s) => ({ store_id: s.store_id, usable: s.usable, reason: s.reason, exclusive: s.exclusive_name }));
          const st = stores.find((s) => s.usable && s.bc_id);
          if (st) {
            const p = await listProducts(bid, a.advertiser_id, got.conn, st);
            const usable = p.products.filter((x) => x.usable);
            row.products = {
              seen: p.products.length, total: p.total, total_page: p.total_page, usable: usable.length,
              occupied: p.products.filter((x) => x.reason === "OCCUPIED").length,
              not_available: p.products.filter((x) => x.reason === "NOT_AVAILABLE").length,
              top_usable: usable.slice(0, 5).map((x) => ({ spu: x.spu, title: x.title.slice(0, 50), sales: x.sales, price: x.price })),
            };
          }
        }
      } catch (e: any) {
        row.error = String(e?.message || e).slice(0, 200);
      }
      accounts.push(row);
    }
    return NextResponse.json({ brand: bid, accounts });
  }

  if (url.searchParams.get("set") === "prodpage") {
    const got = await createContext(bid, adv);
    if (!got || got.ctx.source === "none") {
      // Tokens without our GMV Max scope gate: the same raw reads (store/list → store/product/get), shapes + counts only.
      if (!store) return NextResponse.json({ ...out, error: "no store", source: got?.ctx.source ?? null });
      const raw: Record<string, unknown> = {};
      await withTtContext(bid, "ui", 50_000, async () => {
        const sl = await run("store_list", "/gmv_max/store/list/", { advertiser_id: adv });
        const bc = (sl?.store_list ?? []).find((s: any) => String(s.store_id) === store)?.store_authorized_bc_id;
        if (!bc) { raw.bc = null; return; }
        const q = (filtering: Record<string, unknown>, page = 1) => ({ advertiser_id: adv, bc_id: String(bc), store_id: store,
          filtering: { ad_creation_eligible: "GMV_MAX", ...filtering }, sort_field: "historical_sales", sort_type: "DESC", page, page_size: 100 });
        const p1 = await run("p1", "/store/product/get/", q({}));
        raw.p1 = p1 ? { n: (p1.store_products ?? []).length, page_info: p1.page_info ?? null } : null;
        const first = p1?.store_products?.[0];
        if (p1 && Number(p1.page_info?.total_page ?? 1) > 1) {
          const p2 = await run("p2", "/store/product/get/", q({}, 2));
          raw.p2 = p2 ? { n: (p2.store_products ?? []).length, overlap: (p2.store_products ?? []).filter((x: any) => (p1.store_products ?? []).some((y: any) => String(y.item_group_id) === String(x.item_group_id))).length } : null;
        }
        if (first) {
          const title = String(first.title ?? "");
          const word = (url.searchParams.get("kw") ?? "").trim() || (title.split(/\s+/).find((w: string) => w.length >= 4) ?? title.slice(0, 4));
          const k = await run("kw", "/store/product/get/", q({ product_name: word }));
          raw.kw = k ? { len: word.length, n: (k.store_products ?? []).length, total: k.page_info?.total_number ?? null,
            all_contain: (k.store_products ?? []).every((x: any) => String(x.title ?? "").toLowerCase().includes(word.toLowerCase())) } : null;
          const s = await run("spu", "/store/product/get/", q({ item_group_ids: [String(first.item_group_id)] }));
          raw.spu = s ? { n: (s.store_products ?? []).length, match: String(s.store_products?.[0]?.item_group_id ?? "") === String(first.item_group_id) } : null;
        }
      });
      return NextResponse.json({ ...out, source: got?.ctx.source ?? null, raw });
    }
    const stores = await listStores(bid, adv, got.conn, got.link);
    const st = stores.find((s) => s.usable && s.bc_id);
    if (!st) return NextResponse.json({ ...out, error: "no usable store", stores: stores.length });
    const res: Record<string, unknown> = {};
    const t0 = Date.now();
    const p1 = await productPage(bid, adv, got.conn, st, { page: 1 }).catch((e) => ({ err: String(e?.message || e).slice(0, 200) }) as any);
    res.page1 = p1.err ? p1 : { n: p1.products.length, total_page: p1.total_page, total: p1.total, ms: Date.now() - t0 };
    if (!p1.err && p1.total_page > 1) {
      const p2 = await productPage(bid, adv, got.conn, st, { page: 2 }).catch((e) => ({ err: String(e?.message || e).slice(0, 200) }) as any);
      res.page2 = p2.err ? p2 : { n: p2.products.length, page: p2.page, overlap: p2.products.filter((x: any) => p1.products.some((y: any) => y.spu === x.spu)).length };
    }
    const first = !p1.err ? p1.products[0] : null;
    if (first) {
      const word = (url.searchParams.get("kw") ?? "").trim() || (first.title.split(/\s+/).find((w: string) => w.length >= 4) ?? first.title.slice(0, 4));
      const k = await productPage(bid, adv, got.conn, st, { keyword: word }).catch((e) => ({ err: String(e?.message || e).slice(0, 200) }) as any);
      res.keyword = k.err ? k : { len: word.length, n: k.products.length, total: k.total, all_contain: k.products.every((x: any) => x.title.toLowerCase().includes(word.toLowerCase())) };
      const s = await productPage(bid, adv, got.conn, st, { keyword: first.spu }).catch((e) => ({ err: String(e?.message || e).slice(0, 200) }) as any);
      res.spu = s.err ? s : { n: s.products.length, match: s.products[0]?.spu === first.spu };
    }
    res.unsynced = (await unsyncedCampaigns(bid, adv, st.store_id)).length;
    return NextResponse.json({ ...out, store_id: st.store_id, ...res });
  }

  // ?set=cinfo[&cids=a,b]: /campaign/gmv_max/info/ SHAPE (keys only) for up to 10 of the brand's Product campaigns
  // (default: its latest synced ones), plus the video-selection mode and list length. READ only.
  // ?set=spquota[&adv=]: the Upgraded Smart+ active-campaign quota of one ad account (numbers only). READ only.
  // ?set=audrule&adv=<id>: the stored RULE of up to 10 engagement / LIVE / organic-video audiences of one account
  // (/dmp/custom_audience/get/) — to learn the event labels TikTok really accepts (its docs and API disagree). READ only;
  // audience names + rule (event label, days, source count) — no people data exists in these answers.
  if (url.searchParams.get("set") === "audrule") {
    const adv2 = /^\d{5,25}$/.test(url.searchParams.get("adv") ?? "") ? String(url.searchParams.get("adv")) : adv;
    const rows: { id: string; name: string; type: string }[] = [];
    await withTtContext(bid, "ui", 50_000, async () => {
      const l = await run("aud_list", "/dmp/custom_audience/list/", { advertiser_id: adv2, page: 1, page_size: 100 });
      for (const a of Array.isArray(l?.list) ? l.list : []) {
        const type = String(a?.audience_type ?? a?.custom_audience_type ?? "");
        if (/engag|live|video|shop|business/i.test(type)) rows.push({ id: String(a?.audience_id ?? a?.custom_audience_id ?? ""), name: String(a?.name ?? "").slice(0, 60), type });
      }
      const ids = rows.map((r) => r.id).filter((x) => /^\d{3,25}$/.test(x)).slice(0, 10);
      if (!ids.length) return;
      const g = await run("aud_get", "/dmp/custom_audience/get/", { advertiser_id: adv2, custom_audience_ids: ids, history_size: 0 });
      out.rules = (Array.isArray(g?.list) ? g.list : []).map((x: any) => {
        const ca = x?.audience_details ?? x;
        const rs = ca?.rule_spec ?? ca?.rule ?? null;
        const rules = Array.isArray(rs?.inclusion_rule_set?.rules) ? rs.inclusion_rule_set.rules : [];
        return {
          id: String(ca?.audience_id ?? ""), name: String(ca?.name ?? "").slice(0, 60), type: ca?.audience_type ?? null,
          identity_type: ca?.identity_type ?? null,
          rules: rules.map((r: any) => ({
            days: r?.retention_days ?? null, sources: Array.isArray(r?.event_source_ids) ? r.event_source_ids.length : null,
            filters: (Array.isArray(r?.filter_set?.filters) ? r.filter_set.filters : []).map((f: any) => ({ field: f?.field, operator: f?.operator, value: f?.value })),
          })),
          raw_keys: ca && typeof ca === "object" ? Object.keys(ca) : null,
          rule_raw: rs ? JSON.stringify(rs).slice(0, 600) : null,
        };
      });
    });
    out.audiences = rows.slice(0, 40);
    out.advertiser_id = adv2;
    return NextResponse.json(out);
  }

  // ?set=creative&adv=<id>: response SHAPES for the creative scorecard — 7-day AUCTION_AD report (top ads by spend),
  // /report/ad_benchmark/get/ for the top 3 ads, /report/video_performance/get/ (VIDEO, lifetime) for the top ad's video,
  // and /tool/diagnosis/get/. READ only; numbers + shapes (no people data exists in these answers).
  if (url.searchParams.get("set") === "creative") {
    const adv2 = /^\d{5,25}$/.test(url.searchParams.get("adv") ?? "") ? String(url.searchParams.get("adv")) : adv;
    const myt = (d: number) => new Date(Date.now() + 8 * 3600_000 - d * 86400_000).toISOString().slice(0, 10);
    await withTtContext(bid, "ui", 55_000, async () => {
      const rep = await run("report", "/report/integrated/get/", {
        advertiser_id: adv2, report_type: "BASIC", service_type: "AUCTION", data_level: "AUCTION_AD", dimensions: ["ad_id"],
        metrics: ["spend", "impressions", "clicks", "video_play_actions", "video_watched_2s", "video_watched_6s", "video_views_p100", "average_video_play", "conversion"],
        start_date: myt(7), end_date: myt(0), page_size: 200,
      });
      const rows = (Array.isArray(rep?.list) ? rep.list : []).map((r: any) => ({ ad: String(r?.dimensions?.ad_id ?? ""), m: r?.metrics ?? {} }))
        .sort((a: any, b: any) => Number(b.m.spend ?? 0) - Number(a.m.spend ?? 0));
      out.top = rows.slice(0, 5);
      const big = rows.filter((r: any) => Number(r.m.impressions ?? 0) >= 1000).slice(0, 3).map((r: any) => r.ad);
      if (big.length) {
        const bm = await run("benchmark", "/report/ad_benchmark/get/", {
          advertiser_id: adv2, dimensions: ["LOCATION", "PLACEMENT"], compare_time_window: "7", filtering: { ad_ids: big },
        });
        out.benchmark_first = Array.isArray(bm?.list) ? JSON.stringify(bm.list[0] ?? null).slice(0, 1500) : null;
      }
      const topAd = rows[0]?.ad;
      if (topAd) {
        const ag = await run("ad_get", "/ad/get/", { advertiser_id: adv2, filtering: { ad_ids: [topAd] }, fields: ["ad_id", "video_id", "adgroup_id", "ad_format"] });
        const a = Array.isArray(ag?.list) ? ag.list[0] : null;
        out.top_ad = a ? { ad_id: a.ad_id, video_id: a.video_id ?? null, adgroup_id: a.adgroup_id ?? null, ad_format: a.ad_format ?? null } : null;
        // In-second ad performance (report_type omitted = AD): works for Spark ads too (no video_id needed).
        const va = await run("video_perf_ad", "/report/video_performance/get/", { advertiser_id: adv2, filtering: { ad_ids: [topAd] }, page_size: 100 });
        out.video_perf_ad_first = va ? JSON.stringify(va).slice(0, 2000) : null;
        if (a?.video_id) {
          const vp = await run("video_perf", "/report/video_performance/get/", {
            advertiser_id: adv2, report_type: "VIDEO", filtering: { video_ids: [String(a.video_id)] }, lifetime: true,
          });
          out.video_perf_first = vp ? JSON.stringify(vp).slice(0, 1500) : null;
        }
      }
      const dg = await run("diagnosis", "/tool/diagnosis/get/", { advertiser_id: adv2 });
      out.diagnosis_first = dg ? JSON.stringify(dg).slice(0, 1500) : null;
    });
    out.advertiser_id = adv2;
    return NextResponse.json(out);
  }

  // ?set=spguard&adv=…&cid=<Smart+ campaign ids>&ag=<Smart+ ad group ids>&mids=<ad_material_ids of the first ad group>:
  // READ only — creative fatigue (/creative_fatigue/get/, last 7 days: counts only) and Smart+ bid protection status at
  // campaign and ad group level (the first item's plain fields: statuses, no spend). Two candidate paths for the latter.
  if (url.searchParams.get("set") === "spguard") {
    const ids = (k: string, max: number) => (url.searchParams.get(k) ?? "").split(",").map((x) => x.trim()).filter((x) => /^\d{5,25}$/.test(x)).slice(0, max);
    const adv2 = /^\d{5,25}$/.test(url.searchParams.get("adv") ?? "") ? String(url.searchParams.get("adv")) : adv;
    const [cids, ags, mids] = [ids("cid", 20), ids("ag", 20), ids("mids", 100)];
    const day = (n: number) => new Date(Date.now() + 8 * 3600_000 - n * 86400_000).toISOString().slice(0, 10);
    const plain = (o: any) => o && typeof o === "object"
      ? Object.fromEntries(Object.entries(o).filter(([k, v]) => !/spend|cost|credit|amount/i.test(k) && (v == null || ["number", "boolean", "string"].includes(typeof v))))
      : null;
    await withTtContext(bid, "ui", 50_000, async () => {
      if (ags[0] && mids.length) {
        const d = await run("fatigue", "/creative_fatigue/get/", {
          advertiser_id: adv2, adgroup_id: ags[0], ad_material_ids: mids, filtering: { start_date: day(7), end_date: day(0) }, page_size: 500,
        });
        const list: any[] = Array.isArray(d?.list) ? d.list : [];
        const ms = list.flatMap((r) => (Array.isArray(r?.metrics) ? r.metrics : []));
        out.fatigue_counts = {
          rows: list.length, dates: [...new Set(list.map((r) => String(r?.date ?? "")))].sort(), metrics: ms.length,
          fatigued: ms.filter((m) => m?.has_fatigue === true).length, not_fatigued: ms.filter((m) => m?.has_fatigue === false).length,
          first_metric_keys: ms[0] ? Object.keys(ms[0]) : null, page_info: plain(d?.page_info),
        };
      }
      for (const [lvl, q] of [["CAMPAIGN", cids], ["ADGROUP", ags]] as const) {
        if (!q.length) continue;
        for (const p of ["/report/bid_protection/status/get/", "/smart_plus/bid_protection/status/get/"]) {
          const name = `bidprot_${lvl.toLowerCase()}${p.startsWith("/smart_plus/") ? "_sp" : ""}`;
          const d = await run(name, p, { advertiser_id: adv2, data_level: lvl, query_ids: q });
          if (d) {
            const list: any[] = Array.isArray(d?.list) ? d.list : [];
            out[`${name}_first`] = plain(list[0]);
            out[`${name}_rows`] = list.length;
            break;
          }
        }
      }
    });
    out.advertiser_id = adv2;
    return NextResponse.json(out);
  }

  if (url.searchParams.get("set") === "spquota") {
    const adv2 = /^\d{5,25}$/.test(url.searchParams.get("adv") ?? "") ? String(url.searchParams.get("adv")) : adv;
    const d = await withTtContext(bid, "ui", 20_000, () => run("sp_quota", "/smart_plus/campaign/quota/get/", { advertiser_id: adv2 }));
    out.quota = d && typeof d === "object"
      ? Object.fromEntries(Object.entries(d).filter(([, v]) => v == null || ["number", "boolean", "string"].includes(typeof v)))
      : null;
    out.advertiser_id = adv2;
    return NextResponse.json(out);
  }

  if (url.searchParams.get("set") === "cinfo") {
    const asked = (url.searchParams.get("cids") ?? "").split(",").map((x) => x.trim()).filter((x) => /^\d{5,25}$/.test(x)).slice(0, 10);
    const rows = await db
      .prepare(
        `SELECT advertiser_id, campaign_id FROM tiktok_gmv_campaign_daily
          WHERE brand_user_id = ? AND NOT demo AND promotion_type ILIKE '%PRODUCT%' AND stat_date >= CURRENT_DATE - 60
          GROUP BY 1, 2 ORDER BY MAX(stat_date) DESC LIMIT 40`
      )
      .all<{ advertiser_id: string; campaign_id: string }>(bid);
    const pick = asked.length ? rows.filter((r) => asked.includes(r.campaign_id)) : rows.slice(0, 10);
    const modes: Record<string, unknown> = {};
    await withTtContext(bid, "ui", 50_000, async () => {
      for (const r of pick) {
        const d = await run(`info_${r.campaign_id}`, "/campaign/gmv_max/info/", { advertiser_id: r.advertiser_id, campaign_id: r.campaign_id });
        if (d) modes[r.campaign_id] = {
          product_video_specific_type: d.product_video_specific_type ?? null, product_specific_type: d.product_specific_type ?? null,
          item_list: Array.isArray(d.item_list) ? d.item_list.length : null, operation_status: d.operation_status ?? null,
        };
      }
    });
    return NextResponse.json({ ...out, modes });
  }

  // ?set=video: the Asset Library video fields (names + URL scheme/host only) from /file/video/ad/search/ and /info/. READ only.
  if (url.searchParams.get("set") === "video") {
    const urlish = (v: unknown) => (typeof v === "string" && /^[a-z]+:\/\//i.test(v) ? v.replace(/^([a-z]+:\/\/[^/?#]+).*$/i, "$1/…") : v);
    const pick = (x: any) => Object.fromEntries(Object.entries(x ?? {}).map(([k, v]) => [k, typeof v === "string" ? urlish(v) : Array.isArray(v) ? `[${v.length}]` : v && typeof v === "object" ? "{…}" : v]));
    const adv2 = /^\d{5,25}$/.test(url.searchParams.get("adv") ?? "") ? String(url.searchParams.get("adv")) : adv;
    const d = await run("video_search", "/file/video/ad/search/", { advertiser_id: adv2, page: 1, page_size: 3 });
    const list: any[] = Array.isArray(d?.list) ? d.list : [];
    out.search_items = list.map(pick);
    // Does the cover host also serve https? (status + type only; the signed URL itself is not returned)
    const cover = typeof list[0]?.video_cover_url === "string" ? String(list[0].video_cover_url) : "";
    if (cover) {
      const up = cover.replace(/^http:\/\//i, "https://");
      out.cover_https = await fetch(up, { method: "GET", signal: AbortSignal.timeout(10_000) })
        .then((r) => ({ status: r.status, type: r.headers.get("content-type") }))
        .catch((e: any) => ({ error: String(e?.message || e).slice(0, 120) }));
    }
    const ids = list.map((v) => String(v?.video_id ?? "")).filter(Boolean);
    if (ids.length) {
      const i = await run("video_info", "/file/video/ad/info/", { advertiser_id: adv2, video_ids: ids });
      out.info_items = (Array.isArray(i?.list) ? i.list : Array.isArray(i) ? i : []).map(pick);
    }
    out.advertiser_id = adv2;
    return NextResponse.json(out);
  }

  // ?set=create: what a first TTAM ad needs (account state, identities, Spark posts, pixels, balance reads). READ only.
  // ?set=metrics&m=a,b,c[&level=campaign|adgroup|ad|material]: which report metric names TikTok accepts (READ only).
  // level=material: the Smart+ creative report (/smart_plus/material_report/overview/, lifetime, advertiser × main_material_id).
  // One call for all; on a refusal, chunks of 8, then one by one inside a refused chunk. Values are never returned.
  if (url.searchParams.get("set") === "metrics") {
    const ms = [...new Set((url.searchParams.get("m") ?? "").split(",").map((x) => x.trim()).filter((x) => /^[a-z0-9_]{2,60}$/.test(x)))].slice(0, 160);
    const lv = url.searchParams.get("level");
    const material = lv === "material";
    const level = material ? "SMART_PLUS_MATERIAL" : lv === "adgroup" ? "AUCTION_ADGROUP" : lv === "ad" ? "AUCTION_AD" : "AUCTION_CAMPAIGN";
    const dim = level === "AUCTION_ADGROUP" ? "adgroup_id" : level === "AUCTION_AD" ? "ad_id" : "campaign_id";
    const day = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const tryM = async (list: string[]) => {
      try {
        if (material)
          await ttFetchMeta("/smart_plus/material_report/overview/", {
            token, bigIntSafe: true, timeoutMs: 15_000,
            query: { advertiser_id: adv, dimensions: ["advertiser_id", "main_material_id"], metrics: list, query_lifetime: true, page: 1, page_size: 1 },
          });
        else
          await ttFetchMeta("/report/integrated/get/", {
            token, bigIntSafe: true, timeoutMs: 15_000,
            query: { advertiser_id: adv, report_type: "BASIC", service_type: "AUCTION", data_level: level, dimensions: [dim], metrics: list, start_date: day, end_date: day, page_size: 1 },
          });
        return null;
      } catch (e: any) {
        return String(e?.message || e).slice(0, 200);
      }
    };
    const res = await withTtContext(bid, "ui", 55_000, async () => {
      const bad: Record<string, string> = {};
      const all = await tryM(ms);
      if (!all) return { ok: ms, bad, calls: 1 };
      let calls = 1;
      const okList: string[] = [];
      for (let i = 0; i < ms.length; i += 8) {
        const chunk = ms.slice(i, i + 8);
        calls++;
        const err = await tryM(chunk);
        if (!err) { okList.push(...chunk); continue; }
        for (const m of chunk) {
          calls++;
          const e1 = await tryM([m]);
          if (e1) bad[m] = e1; else okList.push(m);
        }
      }
      return { ok: okList, bad, calls, first_error: all };
    });
    return NextResponse.json({ advertiser_id: adv, level, ...res });
  }

  // ?set=gmvhour[&day=YYYY-MM-DD]: does /gmv_max/report/get/ give hour buckets (stat_time_hour) for PRODUCT campaigns,
  // products (item_group_id), videos (item_id) and LIVE rooms? READ only. Per query: ok / TikTok message, row count,
  // dimension and metric KEYS, and the first hour labels — never metric values.
  // ?set=fresh[&kind=prod|cre|hc|hp]: the Auto Rules refresh (lib/tiktokSync.ts freshenForRule) for the account's top
  // Product campaigns (max 3), run twice (the second must reuse the first). Reports the result, timings, refresh stamps and
  // row COUNTS only (no values). READ only on TikTok; writes the synced tables like the regular sync.
  if (url.searchParams.get("set") === "fresh") {
    if (!store) return NextResponse.json({ error: "No shop-matched ad account." }, { status: 404 });
    const kind = ["prod", "cre", "hc", "hp"].includes(url.searchParams.get("kind") ?? "") ? url.searchParams.get("kind")! : "prod";
    const day = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const cids = (await db
      .prepare(
        `SELECT campaign_id FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND advertiser_id = ? AND NOT demo AND promotion_type = 'PRODUCT'
           AND stat_date >= ?::date - 7 GROUP BY campaign_id ORDER BY SUM(cost) DESC NULLS LAST LIMIT 3`
      )
      .all<{ campaign_id: string }>(bid, adv, day)).map((r) => r.campaign_id);
    if (!cids.length) return NextResponse.json({ advertiser_id: adv, error: "No Product campaign in the last 7 days." });
    const need: FreshNeed = {
      products: kind === "prod", creatives: kind === "cre",
      hours: kind === "hc" || kind === "hp" ? { level: kind === "hc" ? "campaign" : "product", days: [day] } : null,
    };
    const t0 = Date.now();
    const first = await freshenForRule(bid, adv, store, cids, need, 20_000);
    const ms1 = Date.now() - t0;
    const t1 = Date.now();
    const second = await freshenForRule(bid, adv, store, cids, need, 20_000);
    const ms2 = Date.now() - t1;
    const stamps = await db
      .prepare(
        `SELECT kind, COUNT(*)::int AS n, COUNT(fetched_at)::int AS fetched, COUNT(failed_at)::int AS failed, MIN(fetched_at)::text AS oldest
           FROM tiktok_rule_fresh WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ANY(?::text[]) GROUP BY kind ORDER BY kind`
      )
      .all(bid, adv, cids);
    const rows = kind === "hc" || kind === "hp"
      ? await db
        .prepare(
          `SELECT (item_group_id = '') AS campaign_level, COUNT(*)::int AS n, COUNT(DISTINCT stat_hour)::int AS hours, MAX(synced_at)::text AS synced
             FROM tiktok_gmv_hourly WHERE brand_user_id = ? AND advertiser_id = ? AND NOT demo AND campaign_id = ANY(?::text[])
              AND stat_hour >= ?::text::timestamp GROUP BY 1`
        )
        .all(bid, adv, cids, `${day} 00:00:00`)
      : await db
        .prepare(
          `SELECT COUNT(*)::int AS n, MAX(synced_at)::text AS synced FROM ${kind === "cre" ? "tiktok_gmv_creative_daily" : "tiktok_gmv_product_daily"}
            WHERE brand_user_id = ? AND advertiser_id = ? AND NOT demo AND campaign_id = ANY(?::text[]) AND stat_date = ?::date`
        )
        .all(bid, adv, cids, day);
    return NextResponse.json({ advertiser_id: adv, campaigns: cids.length, kind, first, ms1, second, ms2, stamps, rows });
  }

  // ?set=gmvtoday[&day=YYYY-MM-DD&kw=regex]: for EVERY authorized ad account × each of its GMV Max shops, the LIVE
  // /gmv_max/report/get/ campaigns of that day (the same read the sync makes) — which ones our DB does not hold, and
  // which match <kw> by campaign or account name; plus the shops' GMV Max identities matching <kw>. READ only.
  if (url.searchParams.get("set") === "gmvtoday") {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("day") ?? "") ? url.searchParams.get("day")!
      : new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const kwRaw = (url.searchParams.get("kw") ?? "inspir|sihat").slice(0, 60);
    const kw = new RegExp(kwRaw.replace(/[^a-z0-9|_ ]/gi, ""), "i");
    const known = new Set((await db
      .prepare(`SELECT DISTINCT campaign_id FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND NOT demo AND stat_date = ?::date AND promotion_type = 'LIVE'`)
      .all<{ campaign_id: string }>(bid, day)).map((r) => String(r.campaign_id)));
    const only = /^\d{6,25}$/.test(url.searchParams.get("adv") ?? "") ? url.searchParams.get("adv")! : null;
    const step = { at: "start" };
    const res = await withTtContext(bid, "ui", 50_000, async () => {
      const t0 = Date.now();
      step.at = "advertisers";
      const auth = (await listAdvertisers(token)).list.filter((a) => !only || a.advertiser_id === only);
      const accounts: unknown[] = [];
      const identities: unknown[] = [];
      const seenStore = new Set<string>();
      for (const a of auth) {
        if (Date.now() - t0 > 38_000) { accounts.push({ id: a.advertiser_id, skipped: "time" }); continue; }
        step.at = "stores " + a.advertiser_id;
        let stores: Awaited<ReturnType<typeof listGmvMaxStores>> = [];
        try { stores = await listGmvMaxStores(token, a.advertiser_id); }
        catch (e: any) { accounts.push({ id: a.advertiser_id, name: a.advertiser_name, stores_error: String(e?.message || e).slice(0, 100) }); continue; }
        for (const s of stores) {
          const row: Record<string, unknown> = { id: a.advertiser_id, name: a.advertiser_name, store: s.store_id, gmv_max: s.is_gmv_max_available };
          if (Date.now() - t0 > 38_000) { accounts.push({ ...row, skipped: "time" }); continue; }
          step.at = "report " + a.advertiser_id + " " + s.store_id;
          try {
            const list = await reportAll(token, {
              advertiser_id: a.advertiser_id, store_ids: [s.store_id], start_date: day, end_date: day,
              dimensions: ["campaign_id", "stat_time_day"],
              metrics: ["campaign_name", "tt_account_name", "operation_status", "cost", "gross_revenue", "live_views"],
              filtering: { gmv_max_promotion_types: ["LIVE"] },
            });
            let cost = 0, active = 0;
            const missing: unknown[] = [], hits: unknown[] = [];
            for (const r of list) {
              const m = r.metrics ?? {};
              const cid = String(r.dimensions?.campaign_id ?? "");
              const c = Number(m.cost) || 0, g = Number(m.gross_revenue) || 0, v = Number(m.live_views) || 0;
              cost += c;
              if (c || g || v) active++;
              const brief = { campaign_id: cid, name: m.campaign_name ?? null, account: m.tt_account_name ?? null, status: m.operation_status ?? null, cost: c, gross: g, views: v };
              if (kw.test(String(m.campaign_name ?? "")) || kw.test(String(m.tt_account_name ?? ""))) hits.push(brief);
              if (!known.has(cid) && (c || g || v)) missing.push(brief);
            }
            Object.assign(row, { campaigns: list.length, active, cost: Math.round(cost * 100) / 100, hits, missing_active: missing.slice(0, 10) });
          } catch (e: any) { row.report_error = String(e?.message || e).slice(0, 120); }
          accounts.push(row);
          if (!seenStore.has(s.store_id) && s.is_gmv_max_available) {
            seenStore.add(s.store_id);
            try {
              const ids = await getGmvMaxIdentities(token, a.advertiser_id, s.store_id, s.store_authorized_bc_id);
              identities.push({ store: s.store_id, via: a.advertiser_id, total: ids.length,
                hits: ids.filter((i) => kw.test(String(i.user_name ?? "")) || kw.test(String(i.display_name ?? "")))
                  .map((i) => ({ type: i.identity_type, id: i.identity_id, user: i.user_name ?? null, name: i.display_name ?? null, gmv_max: i.product_gmv_max_available ?? null })) });
            } catch (e: any) { identities.push({ store: s.store_id, via: a.advertiser_id, error: String(e?.message || e).slice(0, 120) }); }
          }
        }
      }
      return { day, kw: kwRaw, db_campaigns: known.size, authorized: auth.length, accounts, identities, ms: Date.now() - t0 };
    }).catch((e: any) => ({ error: String(e?.message || e).slice(0, 300), at: step.at }));
    return NextResponse.json(res);
  }

  // ?set=ttamtoday[&day=YYYY-MM-DD&adv=<id>]: the AUCTION (non-GMV-Max: LIVE Shopping Ads, Smart+, manual) campaigns
  // that spent that day in every authorized ad account — BASIC /report/integrated/get/ at campaign level. READ only.
  if (url.searchParams.get("set") === "ttamtoday") {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("day") ?? "") ? url.searchParams.get("day")!
      : new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const only = /^\d{6,25}$/.test(url.searchParams.get("adv") ?? "") ? url.searchParams.get("adv")! : null;
    const res = await withTtContext(bid, "ui", 50_000, async () => {
      const t0 = Date.now();
      const auth = (await listAdvertisers(token)).list.filter((a) => !only || a.advertiser_id === only);
      const accounts: unknown[] = [];
      for (const a of auth) {
        if (Date.now() - t0 > 40_000) { accounts.push({ id: a.advertiser_id, skipped: "time" }); continue; }
        const row: Record<string, unknown> = { id: a.advertiser_id, name: a.advertiser_name };
        try {
          const list = await integratedAll(token, {
            advertiser_id: a.advertiser_id, report_type: "BASIC", service_type: "AUCTION", data_level: "AUCTION_CAMPAIGN",
            dimensions: ["campaign_id"], metrics: ["campaign_name", "objective_type", "spend", "total_onsite_shopping_value", "onsite_shopping"],
            start_date: day, end_date: day,
          });
          const spent = list.map((r: any) => ({ campaign_id: String(r.dimensions?.campaign_id ?? ""), name: r.metrics?.campaign_name ?? null,
            objective: r.metrics?.objective_type ?? null, spend: Number(r.metrics?.spend) || 0,
            shop_value: Number(r.metrics?.total_onsite_shopping_value) || 0, purchases: Number(r.metrics?.onsite_shopping) || 0 }))
            .filter((x) => x.spend > 0 || x.shop_value > 0).sort((x, y) => y.spend - x.spend);
          Object.assign(row, { campaigns: list.length, spent: spent.slice(0, 15), spend: Math.round(spent.reduce((s, x) => s + x.spend, 0) * 100) / 100 });
        } catch (e: any) { row.error = String(e?.message || e).slice(0, 140); }
        accounts.push(row);
      }
      return { day, authorized: auth.length, accounts, ms: Date.now() - t0 };
    }).catch((e: any) => ({ error: String(e?.message || e).slice(0, 300) }));
    return NextResponse.json(res);
  }

  // ?set=roomfind&adv=<id>&store=<id>&from=&to=&rooms=a,b: every LIVE campaign of the account with activity in the
  // window (report, as the sync reads it), then each one's room report (room_id dimension) — which campaign reports
  // the given room ids, and every room each campaign served in the window. READ only.
  // ?set=roommulti&adv=&store=[&day=YYYY-MM-DD]: quota research, READ only. Today's LIVE rooms of one ad account read
  // (a) the way the sync does it — one room report per LIVE campaign — and (b) in ONE report with
  // dimensions [campaign_id, room_id] and every LIVE campaign in filtering.campaign_ids (≤100), cost-sorted.
  // Returns calls, rows and per-(campaign, room) differences; ids and numbers only.
  if (url.searchParams.get("set") === "roommulti") {
    const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("day") ?? "") ? url.searchParams.get("day")! : today;
    const a = url.searchParams.get("adv") || adv, st = url.searchParams.get("store") || store;
    if (!/^\d{6,25}$/.test(a) || !/^\d{6,25}$/.test(st)) return NextResponse.json({ error: "adv and store required" }, { status: 400 });
    const res = await withTtContext(bid, "ui", 55_000, async () => {
      let calls = 0;
      const all = async (q: Record<string, unknown>, stopAtZero = false) => {
        const rows: any[] = [];
        for (let page = 1; page <= 20; page++) {
          calls++;
          const r = await ttFetchMeta("/gmv_max/report/get/", { token, query: { ...q, page, page_size: 1000 }, bigIntSafe: true, timeoutMs: 20_000 });
          const list: any[] = (r.data as any)?.list ?? [];
          rows.push(...list);
          const zero = (x: any) => !Number(x?.metrics?.cost) && !Number(x?.metrics?.gross_revenue) && !Number(x?.metrics?.live_views);
          if (page >= Number((r.data as any)?.page_info?.total_page ?? 1) || (stopAtZero && list.length > 0 && zero(list[list.length - 1]))) break;
        }
        return rows;
      };
      const base = { advertiser_id: a, store_ids: [st], start_date: day, end_date: day };
      const M = ["live_status", "cost", "gross_revenue", "orders", "live_views"];
      const t0 = Date.now();
      // Active LIVE campaigns of the day (as the sync picks them: spend, views or gross).
      const camps = (await all({ ...base, dimensions: ["campaign_id"], metrics: ["campaign_name", "operation_status", "cost", "gross_revenue", "live_views"],
        filtering: { gmv_max_promotion_types: ["LIVE"] } }))
        .filter((r: any) => Number(r.metrics?.cost) || Number(r.metrics?.gross_revenue) || Number(r.metrics?.live_views))
        .map((r: any) => String(r.dimensions?.campaign_id ?? "")).filter(Boolean);
      const campCalls = calls;
      const key = (cid: string, rid: string) => `${cid}|${rid}`;
      const nz = (r: any) => Number(r.metrics?.cost) || Number(r.metrics?.gross_revenue) || Number(r.metrics?.live_views);
      // (a) per campaign, as the sync does (early stop on the cost-sorted tail)
      const perCamp = new Map<string, { cost: number; gross: number; views: number }>();
      const tA = Date.now(); const c0 = calls;
      for (const cid of camps.slice(0, 100)) {
        if (Date.now() - t0 > 30_000) break;
        for (const r of await all({ ...base, dimensions: ["room_id"], metrics: M, filtering: { campaign_ids: [cid] }, sort_field: "cost", sort_type: "DESC" }, true))
          if (nz(r)) perCamp.set(key(cid, String(r.dimensions?.room_id)), { cost: Number(r.metrics.cost) || 0, gross: Number(r.metrics.gross_revenue) || 0, views: Number(r.metrics.live_views) || 0 });
      }
      const a_calls = calls - c0, a_ms = Date.now() - tA;
      // (b) one report for every campaign at once: [campaign_id, room_id] (live_status is refused with campaign_id)
      const multi = new Map<string, { cost: number; gross: number; views: number }>();
      let b_error: string | null = null, b_rows = 0; const c1 = calls; const tB = Date.now();
      try {
        const rows = await all({ ...base, dimensions: ["campaign_id", "room_id"], metrics: M.filter((x) => x !== "live_status"),
          filtering: { campaign_ids: camps.slice(0, 100) }, sort_field: "cost", sort_type: "DESC" }, true);
        b_rows = rows.length;
        for (const r of rows) if (nz(r)) multi.set(key(String(r.dimensions?.campaign_id), String(r.dimensions?.room_id)), { cost: Number(r.metrics.cost) || 0, gross: Number(r.metrics.gross_revenue) || 0, views: Number(r.metrics.live_views) || 0 });
      } catch (e: any) { b_error = `${e instanceof TikTokError ? e.code : ""} ${String(e?.message || e).slice(0, 200)}`; }
      const diffs: unknown[] = [];
      for (const k of new Set([...perCamp.keys(), ...multi.keys()])) {
        const x = perCamp.get(k), y = multi.get(k);
        if (!x || !y || Math.abs(x.cost - y.cost) > 0.01 || Math.abs(x.gross - y.gross) > 0.01 || x.views !== y.views) diffs.push({ k, per_campaign: x ?? null, multi: y ?? null });
      }
      // (c) [room_id] only, every campaign at once, with live_status (rooms summed over their campaigns)
      const c2 = calls; const tC = Date.now(); let c_error: string | null = null, c_rows = 0, c_nz = 0, c_cost = 0, c_gross = 0;
      const statuses: Record<string, number> = {};
      try {
        const rows = await all({ ...base, dimensions: ["room_id"], metrics: M, filtering: { campaign_ids: camps.slice(0, 100) },
          sort_field: "cost", sort_type: "DESC" }, true);
        c_rows = rows.length;
        for (const r of rows) if (nz(r)) {
          c_nz++; c_cost += Number(r.metrics.cost) || 0; c_gross += Number(r.metrics.gross_revenue) || 0;
          const s = String(r.metrics.live_status ?? "?"); statuses[s] = (statuses[s] ?? 0) + 1;
        }
      } catch (e: any) { c_error = `${e instanceof TikTokError ? e.code : ""} ${String(e?.message || e).slice(0, 200)}`; }
      const c_one = { calls: calls - c2, ms: Date.now() - tC, rows: c_rows, rooms_nonzero: c_nz, cost: c_cost, gross: c_gross, statuses, error: c_error };
      const sum = (m: Map<string, { cost: number; gross: number }>) => [...m.values()].reduce((s, v) => ({ cost: s.cost + v.cost, gross: s.gross + v.gross }), { cost: 0, gross: 0 });
      return { adv: a, store: st, day, live_campaigns: camps.length, campaign_list_calls: campCalls,
        a_per_campaign: { calls: a_calls, ms: a_ms, rooms_nonzero: perCamp.size, ...sum(perCamp) },
        b_one_call: { calls: calls - c1, ms: Date.now() - tB, rows: b_rows, rooms_nonzero: multi.size, error: b_error, ...sum(multi) },
        c_room_only: c_one,
        diffs: diffs.slice(0, 20), diff_count: diffs.length };
    }).catch((e: any) => ({ error: String(e?.message || e).slice(0, 300) }));
    return NextResponse.json(res);
  }

  if (url.searchParams.get("set") === "roomfind") {
    const d10 = (k: string, dflt: string) => (/^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get(k) ?? "") ? url.searchParams.get(k)! : dflt);
    const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const from = d10("from", today), to = d10("to", today);
    const a = url.searchParams.get("adv") ?? "", st = url.searchParams.get("store") ?? "";
    if (!/^\d{6,25}$/.test(a) || !/^\d{6,25}$/.test(st)) return NextResponse.json({ error: "adv and store required" }, { status: 400 });
    const want = new Set((url.searchParams.get("rooms") ?? "").split(",").map((x) => x.trim()).filter((x) => /^\d{6,25}$/.test(x)));
    const res = await withTtContext(bid, "ui", 50_000, async () => {
      const t0 = Date.now();
      const camps = (await reportAll(token, {
        advertiser_id: a, store_ids: [st], start_date: from, end_date: to, dimensions: ["campaign_id"],
        metrics: ["campaign_name", "tt_account_name", "operation_status", "cost", "gross_revenue", "live_views"],
        filtering: { gmv_max_promotion_types: ["LIVE"] },
      })).filter((r: any) => Number(r.metrics?.cost) || Number(r.metrics?.gross_revenue) || Number(r.metrics?.live_views));
      const found: unknown[] = [];
      const campaigns: unknown[] = [];
      for (const c of camps) {
        const cid = String(c.dimensions?.campaign_id ?? "");
        const m = c.metrics ?? {};
        const row: Record<string, unknown> = { campaign_id: cid, name: m.campaign_name ?? null, account: m.tt_account_name ?? null,
          status: m.operation_status ?? null, cost: Number(m.cost) || 0, gross: Number(m.gross_revenue) || 0 };
        if (Date.now() - t0 > 42_000) { campaigns.push({ ...row, skipped: "time" }); continue; }
        try {
          const rooms = (await reportAll(token, {
            advertiser_id: a, store_ids: [st], start_date: from, end_date: to, dimensions: ["room_id"],
            metrics: ["live_name", "live_status", "live_launched_time", "cost", "gross_revenue", "live_views"],
            filtering: { campaign_ids: [cid] },
          })).filter((r: any) => Number(r.metrics?.cost) || Number(r.metrics?.gross_revenue) || Number(r.metrics?.live_views))
            .map((r: any) => ({ room_id: String(r.dimensions?.room_id ?? ""), launched_utc: r.metrics?.live_launched_time ?? null,
              status: r.metrics?.live_status ?? null, cost: Number(r.metrics?.cost) || 0, gross: Number(r.metrics?.gross_revenue) || 0,
              views: Number(r.metrics?.live_views) || 0 }));
          row.rooms = rooms;
          for (const r of rooms) if (want.has(r.room_id)) found.push({ ...r, campaign_id: cid, campaign: m.campaign_name ?? null, account: m.tt_account_name ?? null });
        } catch (e: any) { row.rooms_error = String(e?.message || e).slice(0, 120); }
        campaigns.push(row);
      }
      return { adv: a, store: st, from, to, wanted: [...want], found, active_campaigns: camps.length, campaigns, ms: Date.now() - t0 };
    }).catch((e: any) => ({ error: String(e?.message || e).slice(0, 300) }));
    return NextResponse.json(res);
  }

  // ?set=livenow[&max=4]: what /identity/live/get/ answers for the brand's accounts that are on air now (is there a
  // current-viewer field?). READ only; long strings are cut, picture / stream links are not returned.
  if (url.searchParams.get("set") === "livenow") {
    const max = Math.min(8, Math.max(1, Number(url.searchParams.get("max")) || 4));
    const accs = await db
      .prepare(
        `SELECT DISTINCT lower(creator_username) AS u, live_id, views::int AS views, pcu FROM tiktok_shop_lives
          WHERE brand_user_id = ? AND NOT demo AND ended_at IS NULL AND synced_at > now() - interval '90 minutes'`
      )
      .all<{ u: string; live_id: string; views: number | null; pcu: number | null }>(bid);
    const stores = await db
      .prepare("SELECT DISTINCT advertiser_id, store_id FROM tiktok_ads_links WHERE brand_user_id = ? AND selected AND store_id <> '' LIMIT 3")
      .all<{ advertiser_id: string; store_id: string }>(bid);
    const clean = (v: any): any =>
      Array.isArray(v) ? v.slice(0, 2).map(clean)
        : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]))
          : typeof v === "string" ? (/^https?:/.test(v) ? "<url>" : v.slice(0, 60)) : v;
    const res = await withTtContext(bid, "ui", 50_000, async () => {
      const out: unknown[] = [], types: Record<string, number> = {};
      let n = 0;
      for (const s of stores) {
        const bc = (await listGmvMaxStores(token, s.advertiser_id)).find((x) => x.store_id === s.store_id)?.store_authorized_bc_id ?? null;
        const ids = await getGmvMaxIdentities(token, s.advertiser_id, s.store_id, bc);
        for (const i of ids) types[i.identity_type] = (types[i.identity_type] ?? 0) + 1;
        for (const a of accs) {
          const i = ids.find((x) => String(x.user_name ?? "").toLowerCase() === a.u);
          if (!i || n >= max) continue;
          n++;
          const query = { advertiser_id: s.advertiser_id, identity_id: i.identity_id, identity_type: i.identity_type,
            ...(i.identity_authorized_bc_id ? { identity_authorized_bc_id: i.identity_authorized_bc_id } : {}), cursor: 0 };
          try {
            out.push({ acc: a.u, live_id: a.live_id, shop_views: a.views, type: i.identity_type, answer: clean((await ttFetchMeta("/identity/live/get/", { token, bigIntSafe: true, query })).data) });
          } catch (e: any) {
            out.push({ acc: a.u, type: i.identity_type, code: e instanceof TikTokError ? e.code : null, error: String(e?.message || e).slice(0, 200) });
          }
        }
      }
      return out.length ? { types, out } : { types, out, note: "no identity matches an account on air" };
    }).catch((e: any) => ({ error: String(e?.message || e).slice(0, 300) }));
    return NextResponse.json({ on_air: accs, stores: stores.length, res });
  }

  // ?set=bcextras: the hourly relink's Business Center discovery (lib/adsAccounts.ts bcExtras) without its writes —
  // which BC ad accounts outside TikTok's authorised list this token can read (would be linked) or is refused. READ only.
  if (url.searchParams.get("set") === "bcextras") {
    const res = await withTtContext(bid, "ui", 50_000, async () => {
      const t0 = Date.now();
      const auth = (await listAdvertisers(token)).list;
      const r = await bcExtras(token, new Set(auth.map((a) => a.advertiser_id)));
      return { authorized: auth.length, ...r, ms: Date.now() - t0 };
    }).catch((e: any) => ({ error: String(e?.message || e).slice(0, 300) }));
    return NextResponse.json(res);
  }

  // ?set=bcpixel[&pixel=<id>]: Business Center Pixels as the connected user sees them (/bc/asset/get/, assets assigned
  // to that user) vs every Pixel of the BC (/bc/asset/admin/get/, BC admins only) — does a Pixel missing from Batch
  // Cipta's "Pautkan melalui BC" list show up in the admin read? Per BC: ok / TikTok message, Pixel ids + names,
  // relation type/status. READ only; nothing is linked or changed.
  if (url.searchParams.get("set") === "bcpixel") {
    const want = /^\d{5,25}$/.test(url.searchParams.get("pixel") ?? "") ? url.searchParams.get("pixel")! : null;
    const res = await withTtContext(bid, "ui", 50_000, async () => {
      const bcs = ((await ttFetchMeta("/bc/get/", { token, query: { page: 1, page_size: 50 }, bigIntSafe: true, timeoutMs: 15_000 })).data?.list ?? [])
        .map((b: any) => ({ bc_id: String(b?.bc_info?.bc_id ?? b?.bc_id ?? ""), name: String(b?.bc_info?.name ?? b?.name ?? ""),
          role: String(b?.user_role ?? b?.bc_info?.user_role ?? "") || null }))
        .filter((b: { bc_id: string }) => b.bc_id)
        .slice(0, 5);
      const read = async (path: string, bcId: string) => {
        try {
          const rows: any[] = [];
          for (let page = 1; page <= 4; page++) {
            const d = (await ttFetchMeta(path, { token, query: { bc_id: bcId, asset_type: "PIXEL", page, page_size: 50 }, bigIntSafe: true, timeoutMs: 15_000 })).data;
            rows.push(...(Array.isArray(d?.list) ? d.list : []));
            if (Number(d?.page_info?.total_page ?? 1) <= page) break;
          }
          const px = rows.map((x) => ({
            id: String(x?.asset_id ?? x?.pixel_id ?? ""), name: String(x?.asset_name ?? x?.pixel_name ?? ""),
            relation_type: x?.relation_type ?? null, relation_status: x?.relation_status ?? null,
          })).filter((x) => x.id);
          return { ok: true, n: px.length, ...(want ? { has_pixel: px.some((x) => x.id === want) } : {}), pixels: px.slice(0, 30) };
        } catch (e: any) {
          return { ok: false, code: e instanceof TikTokError ? e.code : null, message: String(e?.message || e).slice(0, 200) };
        }
      };
      const out = [];
      for (const b of bcs) out.push({ ...b, user_get: await read("/bc/asset/get/", b.bc_id), admin_get: await read("/bc/asset/admin/get/", b.bc_id) });
      return { bcs: out };
    }).catch((e: any) => ({ error: String(e?.message || e).slice(0, 300) }));
    return NextResponse.json(res);
  }

  // ?set=gmv2&rt=OVERVIEW|CAMPAIGN|PRODUCT|ROOM|ITEM|SESSION&dims=a,b&m=x,y[&f=<filtering json>][&days=3]:
  // one READ of the v2.0 GMV Max report on the brand's top shop account — first rows + shape, to learn the
  // real answer (SESSION split by bid type, LIVE ITEM rows, shop-wide OVERVIEW) before syncing it.
  if (url.searchParams.get("set") === "gmv2") {
    if (!store) return NextResponse.json({ error: "No shop-matched ad account." }, { status: 404 });
    const rt = String(url.searchParams.get("rt") ?? "").toUpperCase();
    if (!["OVERVIEW", "CAMPAIGN", "PRODUCT", "ROOM", "ITEM", "SESSION"].includes(rt)) return NextResponse.json({ error: "rt?" }, { status: 400 });
    const list = (k: string) => [...new Set((url.searchParams.get(k) ?? "").split(",").map((x) => x.trim()).filter((x) => /^[a-z0-9_]{2,60}$/.test(x)))].slice(0, 40);
    let filtering: unknown;
    if (url.searchParams.get("f")) {
      try { filtering = JSON.parse(String(url.searchParams.get("f")).slice(0, 2000)); } catch { return NextResponse.json({ error: "f: bad JSON" }, { status: 400 }); }
    }
    const days = Math.min(30, Math.max(1, Number(url.searchParams.get("days")) || 3));
    const to = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const from = new Date(Date.now() + 8 * 3_600_000 - (days - 1) * 86_400_000).toISOString().slice(0, 10);
    const r = await withTtContext(bid, "ui", 50_000, async () => {
      try {
        const x = await ttFetchMeta("/v2.0/gmv_max/report/get/", {
          token, bigIntSafe: true, timeoutMs: 25_000,
          query: { advertiser_id: adv, store_ids: [store], report_type: rt, dimensions: list("dims"), metrics: list("m"),
            start_date: from, end_date: to, page: 1, page_size: 50, ...(filtering ? { filtering } : {}) },
        });
        const rows: any[] = Array.isArray(x.data?.list) ? x.data.list : [];
        return { ok: true, request_id: x.requestId, shape: shape(x.data), rows: rows.length, page_info: x.data?.page_info ?? null, first: rows.slice(0, 4) };
      } catch (e: any) {
        return { ok: false, code: e instanceof TikTokError ? e.code : null, message: String(e?.message || e).slice(0, 400), request_id: e instanceof TikTokError ? e.requestId : null };
      }
    });
    return NextResponse.json({ advertiser_id: adv, report_type: rt, from, to, ...r });
  }

  // ?set=gmvm&level=campaign|creative&m=a,b: are these /gmv_max/report/get/ metrics accepted with the sync's own
  // dimensions (campaign_id × day, or campaign × SPU × post × day) for the account's top Product campaign, last 3 days?
  // Per metric: ok / TikTok message, and how many rows carry a non-null value. Never the values. READ only.
  if (url.searchParams.get("set") === "gmvm") {
    if (!store) return NextResponse.json({ error: "No shop-matched ad account." }, { status: 404 });
    const ms = [...new Set((url.searchParams.get("m") ?? "").split(",").map((x) => x.trim()).filter((x) => /^[a-z0-9_]{2,60}$/.test(x)))].slice(0, 30);
    const creative = url.searchParams.get("level") === "creative";
    // level=room (LIVE only): the rule engine's LIVE-room read — dimensions [room_id] of the top LIVE campaign.
    const room = !creative && url.searchParams.get("level") === "room";
    const ptype = room || (!creative && url.searchParams.get("type") === "LIVE") ? "LIVE" : "PRODUCT";
    const to = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const from = new Date(Date.now() + 8 * 3_600_000 - 3 * 86_400_000).toISOString().slice(0, 10);
    const pc = await db
      .prepare(
        `SELECT campaign_id FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND advertiser_id = ? AND NOT demo AND promotion_type = ?
           AND stat_date >= ?::date GROUP BY campaign_id ORDER BY SUM(cost) DESC NULLS LAST LIMIT 1`
      )
      .get<{ campaign_id: string }>(bid, adv, ptype, from);
    if (!pc) return NextResponse.json({ error: `No recent ${ptype} campaign.` }, { status: 404 });
    const spus = creative ? (await db
      .prepare(`SELECT item_group_id FROM tiktok_gmv_creative_daily WHERE brand_user_id = ? AND campaign_id = ? AND NOT demo AND stat_date >= ?::date
                  GROUP BY 1 ORDER BY SUM(cost) DESC NULLS LAST LIMIT 5`)
      .all<{ item_group_id: string }>(bid, pc.campaign_id, from)).map((r) => r.item_group_id) : [];
    const q = creative
      ? { dimensions: ["campaign_id", "item_group_id", "item_id", "stat_time_day"], filtering: { campaign_ids: [pc.campaign_id], item_group_ids: spus } }
      : room ? { dimensions: ["room_id"], filtering: { campaign_ids: [pc.campaign_id] } }
      : { dimensions: ["campaign_id", "stat_time_day"], filtering: { campaign_ids: [pc.campaign_id], gmv_max_promotion_types: [ptype] } };
    const tryM = async (list: string[]) => {
      try {
        const r = await ttFetchMeta("/gmv_max/report/get/", {
          token, bigIntSafe: true, timeoutMs: 20_000,
          query: { advertiser_id: adv, store_ids: [store], start_date: from, end_date: to, metrics: ["cost", ...list], page: 1, page_size: 200, ...q },
        });
        const rows: any[] = Array.isArray(r.data?.list) ? r.data.list : [];
        // Unit check (one ratio, no values): TikTok's product_click_rate ÷ (clicks ÷ impressions × 100) — 1 = percent.
        const ratios = rows
          .map((x) => { const m = x?.metrics ?? {}; const i = Number(m.product_impressions), c = Number(m.product_clicks), pr = Number(m.product_click_rate);
            return i > 0 && c > 0 && pr > 0 ? pr / ((c / i) * 100) : NaN; })
          .filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
        const unit = ratios.length ? Math.round(ratios[Math.floor(ratios.length / 2)] * 1000) / 1000 : null;
        return { rows: rows.length, click_rate_unit_ratio: unit, present: Object.fromEntries(list.map((m) => [m, rows.filter((x) => x?.metrics?.[m] != null && x.metrics[m] !== "" && x.metrics[m] !== "-").length])) };
      } catch (e: any) {
        return { error: String(e?.message || e).slice(0, 200), code: e instanceof TikTokError ? e.code : null };
      }
    };
    const res = await withTtContext(bid, "ui", 55_000, async () => {
      const all = await tryM(ms);
      if (!("error" in all)) return { all };
      const one: Record<string, unknown> = {};
      for (const m of ms) one[m] = await tryM([m]);
      return { all, one };
    });
    return NextResponse.json({ advertiser_id: adv, level: creative ? "creative" : room ? "room" : "campaign", type: ptype, spus: spus.length, from, to, ...res });
  }

  if (url.searchParams.get("set") === "gmvhour") {
    if (!store) return NextResponse.json({ error: "No shop-matched ad account." }, { status: 404 });
    const dayQ = url.searchParams.get("day") ?? "";
    const day = /^\d{4}-\d{2}-\d{2}$/.test(dayQ) ? dayQ : new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const top = (type: string) => db
      .prepare(
        `SELECT campaign_id FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND advertiser_id = ? AND NOT demo AND promotion_type = ?
           AND stat_date >= ?::date - 3 GROUP BY campaign_id ORDER BY SUM(cost) DESC NULLS LAST LIMIT 1`
      )
      .get<{ campaign_id: string }>(bid, adv, type, day);
    const pc = (await top("PRODUCT"))?.campaign_id ?? null, lc = (await top("LIVE"))?.campaign_id ?? null;
    const room = lc ? await db
      .prepare("SELECT room_id FROM tiktok_live_rooms WHERE brand_user_id = ? AND campaign_id = ? AND NOT demo AND room_id IS NOT NULL ORDER BY launched_at DESC NULLS LAST LIMIT 1")
      .get<{ room_id: string }>(bid, lc) : null;
    const spu = pc ? await db
      .prepare("SELECT item_group_id FROM tiktok_gmv_product_daily WHERE brand_user_id = ? AND campaign_id = ? AND NOT demo AND item_group_id NOT IN ('', '-1') ORDER BY stat_date DESC, cost DESC NULLS LAST LIMIT 1")
      .get<{ item_group_id: string }>(bid, pc) : null;
    const res: Record<string, unknown> = { advertiser_id: adv, day, product_campaign: !!pc, live_campaign: !!lc, room: !!room, spu: !!spu };
    const tryQ = async (name: string, q: Record<string, unknown>) => {
      try {
        const r = await ttFetchMeta("/gmv_max/report/get/", {
          token, bigIntSafe: true, timeoutMs: 20_000,
          query: { advertiser_id: adv, store_ids: [store], start_date: day, end_date: day, metrics: ["cost", "orders", "gross_revenue"], page: 1, page_size: 1000, ...q },
        });
        const list: any[] = Array.isArray(r.data?.list) ? r.data.list : [];
        const hours = [...new Set(list.map((x) => String(x?.dimensions?.stat_time_hour ?? "")).filter(Boolean))].sort();
        res[name] = { ok: true, rows: list.length, total_pages: r.data?.page_info?.total_page ?? null, dims: Object.keys(list[0]?.dimensions ?? {}),
          metric_keys: Object.keys(list[0]?.metrics ?? {}), hours_first: hours.slice(0, 3), hours_last: hours.slice(-2), hour_count: hours.length };
      } catch (e: any) {
        res[name] = { ok: false, code: e instanceof TikTokError ? e.code : null, message: String(e?.message || e).slice(0, 220) };
      }
    };
    await withTtContext(bid, "ui", 55_000, async () => {
      if (lc) await tryQ("live_campaign_hour", { dimensions: ["campaign_id", "stat_time_hour"], filtering: { campaign_ids: [lc], gmv_max_promotion_types: ["LIVE"] } });
      if (pc) {
        await tryQ("product_campaign_hour", { dimensions: ["campaign_id", "stat_time_hour"], filtering: { campaign_ids: [pc], gmv_max_promotion_types: ["PRODUCT"] } });
        await tryQ("product_item_group_hour", { dimensions: ["item_group_id", "stat_time_hour"], filtering: { campaign_ids: [pc] } });
        if (spu) await tryQ("product_item_hour", { dimensions: ["item_group_id", "item_id", "stat_time_hour"], filtering: { campaign_ids: [pc], item_group_ids: [spu.item_group_id] } });
      }
      if (lc && room) await tryQ("live_room_hour", { dimensions: ["room_id", "stat_time_hour"], filtering: { campaign_ids: [lc], room_ids: [room.room_id] } });
      if (lc) await tryQ("live_room_hour_nofilter", { dimensions: ["room_id", "stat_time_hour"], filtering: { campaign_ids: [lc] } });
      if (lc) await tryQ("live_room_day", { dimensions: ["room_id"], filtering: { campaign_ids: [lc] } });
    });
    return NextResponse.json(res);
  }

  // ?set=clog: TikTok's change log asked for in four ways side by side (as the app asks, without operation types,
  // 28 days, without a time zone): row counts and a masked outline (digits and e-mails hidden). READ only.
  if (url.searchParams.get("set") === "clog") {
    const p2 = (n: number) => String(n).padStart(2, "0");
    const at = (ms: number) => {
      const d = new Date(ms + 8 * 3600_000);
      return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:00`;
    };
    const now = Date.now(), day = 86_400_000, tz = "Asia/Kuala_Lumpur", ops = ["CREATE", "STATUS", "UPDATE", "DELETE"];
    const ways: Record<string, Record<string, unknown>> = {
      app: { start_time: at(now - 3 * day), end_time: at(now), timezone: tz, operation_types: ops },
      no_ops: { start_time: at(now - 3 * day), end_time: at(now), timezone: tz },
      days28: { start_time: at(now - 28 * day), end_time: at(now), timezone: tz },
      no_tz: { start_time: at(now - 3 * day), end_time: at(now) },
    };
    const res: Record<string, unknown> = {};
    await withTtContext(bid, "ui", 50_000, async () => {
      const ids: Record<string, string> = {};
      for (const [k, body] of Object.entries(ways)) {
        try {
          const { data } = await ttFetchMeta("/changelog/task/create/", { token, method: "POST", body: { advertiser_id: adv, ...body }, bigIntSafe: true, timeoutMs: 10_000 });
          ids[k] = String(data?.task_id ?? "");
        } catch (e) { res[k] = { step: "create", error: String((e as Error)?.message ?? e).slice(0, 200) }; }
      }
      for (let i = 0; i < 6 && Object.keys(ids).length; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        for (const [k, id] of Object.entries(ids)) {
          try {
            const { data: c } = await ttFetchMeta("/changelog/task/check/", { token, query: { advertiser_id: adv, task_id: id }, timeoutMs: 10_000 });
            if (String(c?.status) === "PROCESSING") continue;
            delete ids[k];
            const { data: d } = await ttFetchMeta("/changelog/task/download/", { token, query: { advertiser_id: adv, task_id: id }, timeoutMs: 15_000 });
            const src = d?.changelog ?? d, text = csvText(src);
            res[k] = { status: c?.status, lines: text?.split("\n").length ?? null, parsed: parseChangelog(src)?.length ?? null, head: text ? shapeOf(text) : shapeOf(d) };
          } catch (e) { delete ids[k]; res[k] = { step: "read", error: String((e as Error)?.message ?? e).slice(0, 200) }; }
        }
      }
      for (const k of Object.keys(ids)) res[k] = { status: "still processing" };
    });
    return NextResponse.json({ adv, ways: res });
  }

  // READ only: which shape of the search-terms report TikTok accepts for this ad account (30 days).
  if (url.searchParams.get("set") === "searchterms") {
    const day = (n: number) => new Date(Date.now() + 8 * 3600_000 - n * 86_400_000).toISOString().slice(0, 10);
    const base = { advertiser_id: adv, start_date: day(29), end_date: day(0), page: 1, page_size: 20, metrics: ["spend", "impressions", "clicks", "conversion"] };
    const shapes: [string, Record<string, unknown>][] = [
      ["adv_search_terms", { report_type: "BASIC", service_type: "AUCTION", data_level: "AUCTION_ADVERTISER", dimensions: ["advertiser_id", "search_terms"] }],
      ["camp_search_terms", { report_type: "BASIC", service_type: "AUCTION", data_level: "AUCTION_CAMPAIGN", dimensions: ["campaign_id", "search_terms"] }],
      ["adgroup_search_terms", { report_type: "BASIC", service_type: "AUCTION", data_level: "AUCTION_ADGROUP", dimensions: ["adgroup_id", "search_terms"] }],
      ["ad_search_terms", { report_type: "BASIC", service_type: "AUCTION", data_level: "AUCTION_AD", dimensions: ["ad_id", "search_terms"] }],
      ["adv_ad_type", { report_type: "BASIC", service_type: "AUCTION", data_level: "AUCTION_ADVERTISER", dimensions: ["advertiser_id", "ad_type"] }],
    ];
    const res: Record<string, unknown> = {};
    await withTtContext(bid, "ui", 50_000, async () => {
      for (const [k, q] of shapes) {
        const d = await run(k, "/report/integrated/get/", { ...base, ...q });
        if (d) res[k] = { total: d.page_info?.total_number ?? null, rows: (d.list ?? []).slice(0, 12) };
      }
    });
    return NextResponse.json({ ...out, values: res });
  }
  if (url.searchParams.get("set") === "create") {
    const bc = /^\d{5,25}$/.test(url.searchParams.get("bc") ?? "") ? String(url.searchParams.get("bc")) : null;
    const vals: Record<string, unknown> = {};
    await withTtContext(bid, "ui", 55_000, async () => {
      const info = await run("advertiser_info", "/advertiser/info/", {
        advertiser_ids: [adv], fields: ["advertiser_id", "name", "currency", "timezone", "status", "balance", "create_time", "owner_bc_id", "role"],
      });
      const i0 = info?.list?.[0];
      if (i0) vals.account = { name: i0.name, status: i0.status, balance: i0.balance, currency: i0.currency, timezone: i0.timezone,
        create_time: i0.create_time, owner_bc_id: i0.owner_bc_id ?? null, role: i0.role ?? null };
      const sp = await run("advertiser_special", "/advertiser/info/", { advertiser_ids: [adv], fields: ["can_use_custom_identity", "ads_only_mode"] });
      const s0 = sp?.list?.[0];
      if (s0) vals.special = { can_use_custom_identity: s0.can_use_custom_identity ?? null, ads_only_mode: s0.ads_only_mode ?? null };
      const ids: unknown[] = [];
      for (const type of ["CUSTOMIZED_USER", "AUTH_CODE", "TT_USER", "BC_AUTH_TT"]) {
        if (type === "BC_AUTH_TT" && !bc) continue;
        const d = await run(`identity_${type}`, "/identity/get/", {
          advertiser_id: adv, identity_type: type, page_size: 100, ...(type === "BC_AUTH_TT" ? { identity_authorized_bc_id: bc } : {}),
        });
        for (const x of (d?.identity_list ?? []))
          ids.push({ type, identity_id: x.identity_id, display_name: x.display_name ?? null, username: x.username ?? null,
            can_pull_video: x.can_pull_video ?? null, can_push_video: x.can_push_video ?? null, available_status: x.available_status ?? null });
      }
      vals.identities = ids;
      const tv = await run("tt_video_list", "/tt_video/list/", { advertiser_id: adv, page_size: 20 });
      vals.spark_posts = (tv?.list ?? tv?.videos ?? []).map((v: any) => ({
        item_id: v.item_id ?? v.video_info?.item_id ?? null, status: v.status ?? null,
        auth_start: v.auth_info?.auth_start_time ?? null, auth_end: v.auth_info?.auth_end_time ?? null,
        ad_auth_status: v.auth_info?.ad_auth_status ?? null, account: v.user_info?.identity ?? v.user_info?.display_name ?? null,
      }));
      const px = await run("pixel_list", "/pixel/list/", { advertiser_id: adv, page_size: 20 });
      vals.pixels = (px?.pixels ?? px?.list ?? []).map((x: any) => ({ pixel_id: x.pixel_id, name: x.pixel_name ?? x.name ?? null, status: x.activity_status ?? x.pixel_status ?? null }));
      if (bc) {
        const ab = await run("advertiser_balance_get", "/advertiser/balance/get/", { bc_id: bc, page_size: 10 });
        vals.advertiser_balance = (ab?.advertiser_account_list ?? ab?.list ?? [])
          .filter((x: any) => String(x.advertiser_id) === adv)
          .map((x: any) => ({ cash: x.account_balance ?? x.cash_balance ?? null, valid: x.valid_account_balance ?? null, grant: x.grant_balance ?? null,
            currency: x.currency ?? null, budget_mode: x.budget_mode ?? null, budget: x.budget ?? null }));
        const bb = await run("bc_balance_get", "/bc/balance/get/", { bc_id: bc });
        if (bb) vals.bc_balance = { cash: bb.cash_balance ?? null, grant: bb.grant_balance ?? null, currency: bb.currency ?? null };
      }
    });
    return NextResponse.json({ ...out, values: vals });
  }

  await withTtContext(bid, "ui", 50_000, async () => {
    await run("advertiser_info", "/advertiser/info/", {
      advertiser_ids: [adv], fields: ["advertiser_id", "name", "currency", "timezone", "status", "balance", "role"],
    });
    const stores = await run("store_list", "/gmv_max/store/list/", { advertiser_id: adv });
    if (stores && url.searchParams.get("values") === "1") {
      const s = (stores.store_list ?? []).find((x: any) => String(x.store_id) === store);
      out.store_values = s ? { exclusive_authorized_advertiser_info: s.exclusive_authorized_advertiser_info ?? null,
        is_gmv_max_available: s.is_gmv_max_available, store_role: s.store_role ?? null } : null;
    }
    if (store) await run("exclusive_auth", "/gmv_max/exclusive_authorization/get/", { advertiser_id: adv, store_id: store });
    const camps = await run("campaign_get_live", "/gmv_max/campaign/get/", {
      advertiser_id: adv, filtering: { gmv_max_promotion_types: ["LIVE_GMV_MAX"] }, page_size: 5,
    });
    await run("campaign_get_product", "/gmv_max/campaign/get/", {
      advertiser_id: adv, filtering: { gmv_max_promotion_types: ["PRODUCT_GMV_MAX"] }, page_size: 5,
    });
    const first = camps?.list?.[0]?.campaign_id;
    if (first) {
      const info = await run("campaign_info", "/campaign/gmv_max/info/", { advertiser_id: adv, campaign_id: String(first) });
      if (info && url.searchParams.get("values") === "1")
        out.campaign_values = {
          campaign_name: info.campaign_name, operation_status: info.operation_status, budget: info.budget,
          roas_bid: info.roas_bid, shopping_ads_type: info.shopping_ads_type, schedule_type: info.schedule_type,
          schedule_start_time: info.schedule_start_time ?? null, schedule_end_time: info.schedule_end_time ?? null,
          auto_budget: info.auto_budget ?? null, promotion_days: info.promotion_days ?? null,
        };
      await run("changelog", "/gmv_max/campaign/changelog/get/", { advertiser_id: adv, campaign_id: String(first), page_size: 5 });
      await run("session_list", "/campaign/gmv_max/session/list/", { advertiser_id: adv, campaign_id: String(first) });
    }
    if (store) {
      await run("bid_recommend_product", "/gmv_max/bid/recommend/", {
        advertiser_id: adv, store_id: store, shopping_ads_type: "PRODUCT", optimization_goal: "VALUE",
      });
      await run("identity_get", "/gmv_max/identity/get/", { advertiser_id: adv, store_id: store });
    }
    // Auction (TTAM) reads: campaign list + the BASIC report the TTAM sync uses.
    await run("campaign_get_auction", "/campaign/get/", { advertiser_id: adv, page_size: 5 });
    await run("smart_plus_campaign_get", "/smart_plus/campaign/get/", { advertiser_id: adv, page_size: 5 });
    await run("bc_get", "/bc/get/", { page_size: 5 });
  });
  return NextResponse.json(out);
}

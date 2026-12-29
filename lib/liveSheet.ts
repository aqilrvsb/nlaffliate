import db from "@/lib/db";
import { HOME_CURRENCY, rateMap } from "@/lib/fx";
import { decryptToken, ttFetchMeta } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";

/**
 * Reporting Sheet per LIVE (owner's sheet, 29 Dec 2026): C.Viewers, R.Target, G.Revenue, Cost, ROI, V.Boost, C.V.Boost, D.Time.
 *   C.Viewers          cost per view = Cost ÷ GMV Max LIVE views (owner, 29 Dec 2026: "cost per view", not a viewer count).
 *   Cost / G.Revenue   GMV Max totals of the LIVE recorded every few minutes while it runs (tiktok_live_room_snaps).
 *   V.Boost / C.V.Boost  Viewer Boost budget / cost (v2.0 GMV Max report, SESSION, bid_type BOOST) — already inside Cost.
 * The client cuts these curves into 10 / 15 / 20 / 30 minute rows.
 */
type Boost = { room_id: string; budget: number; cost: number };
/** Extra spend modes of one LIVE, set in Seller Center / Ads Manager (TikTok has no API to set them on a LIVE campaign). */
export type LiveBoost = { room_id: string; mode: "viewer" | "creative" | "max"; budget: number; cost: number; campaign_id?: string; /** MYT day last read. */ day?: string };
const MODES: Record<string, LiveBoost["mode"]> = { BOOST: "viewer", CREATIVE_NO_BID: "creative", NO_BID: "max" };
type Fx = { currency: string; per_myr: number } | null | undefined;

const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const r2 = (x: number) => Math.round(x * 100) / 100;
const key = (s: string | null | undefined) => (s ?? "").trim().replace(/^@/, "").toLowerCase();

/** Viewer Boost budget + cost per LIVE room in the window (one LIVE can hold several boosts: summed). READ only. */
export async function readBoosts(token: string, adv: string, store: string, cids: string[], rooms: string[], from: string, to: string, fx: Fx): Promise<Boost[]> {
  return (await readModes(token, adv, store, cids, rooms, from, to, fx, ["BOOST"])).map(({ room_id, budget, cost }) => ({ room_id, budget, cost }));
}

/** Same report for the given bid types: budget + cost per room and mode. READ only. */
async function readModes(token: string, adv: string, store: string, cids: string[], rooms: string[], from: string, to: string, fx: Fx, types: string[]): Promise<LiveBoost[]> {
  const out = new Map<string, LiveBoost>();
  for (let i = 0; i < rooms.length; i += 50) {
    for (let page = 1; page <= 5; page++) {
      const r = await ttFetchMeta("/v2.0/gmv_max/report/get/", {
        token, bigIntSafe: true, timeoutMs: 20_000,
        query: {
          advertiser_id: adv, store_ids: [store], report_type: "SESSION", dimensions: ["session_id", "room_id"], metrics: ["bid_type", "budget", "cost"],
          start_date: from, end_date: to, page, page_size: 200,
          filtering: [
            { field_name: "campaign_id", filter_type: "IN", filter_values: cids.slice(0, 100) },
            { field_name: "room_id", filter_type: "IN", filter_values: rooms.slice(i, i + 50) },
            { field_name: "bid_type", filter_type: "IN", filter_values: types },
          ],
        },
      });
      const list: any[] = Array.isArray(r.data?.list) ? r.data.list : [];
      for (const x of list) {
        const id = String(x?.dimensions?.room_id ?? "");
        const type = String(x?.metrics?.bid_type ?? "").toUpperCase(), mode = MODES[type];
        if (!id || !mode || !types.includes(type)) continue;
        const per = fx && fx.currency !== HOME_CURRENCY ? fx.per_myr : 1;
        const b = out.get(`${id}|${mode}`) ?? { room_id: id, mode, budget: 0, cost: 0 };
        b.budget += n(x.metrics.budget) / per; b.cost += n(x.metrics.cost) / per;
        out.set(`${id}|${mode}`, b);
      }
      if (!list.length || page >= n(r.data?.page_info?.total_page)) break;
    }
  }
  return [...out.values()].map((b) => ({ ...b, budget: r2(b.budget), cost: r2(b.cost) }));
}

const BOOST_EVERY_MIN = 5;
/** After a room pull: record the Viewer Boost of the rooms on air (or ended < 30 min ago), at most every 5 min per ad account. */
export async function snapBoosts(bid: number, token: string, adv: string, store: string, fx: Fx): Promise<void> {
  const rooms = await db
    .prepare(
      `SELECT DISTINCT room_id, campaign_id FROM tiktok_live_rooms
        WHERE brand_user_id = ? AND advertiser_id = ? AND NOT demo AND room_id IS NOT NULL
          AND launched_at >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '36 hours'
          AND (live_status = 'ONGOING' OR ended_at >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '30 minutes')`
    )
    .all<{ room_id: string; campaign_id: string }>(bid, adv);
  if (!rooms.length) return;
  const claim = await db
    .prepare(
      `UPDATE tiktok_ads_links SET boost_at = now() WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ?
          AND (boost_at IS NULL OR boost_at < now() - make_interval(mins => ?::int)) RETURNING advertiser_id`
    )
    .all<{ advertiser_id: string }>(bid, adv, store, BOOST_EVERY_MIN);
  if (!claim.length) return;
  const myt = Date.now() + 8 * 3600_000;
  const day = (d: number) => new Date(myt - d * 86400_000).toISOString().slice(0, 10);
  const all = await readModes(token, adv, store, [...new Set(rooms.map((r) => r.campaign_id))], [...new Set(rooms.map((r) => r.room_id))], day(1), day(0), fx, Object.keys(MODES));
  // The LIVE cards read this copy (boostsNow): all three modes of the rooms on air, no extra TikTok call. Boosts of
  // today's LIVEs that already ended stay in the list: the card adds them to the campaign's budget of the day.
  const campOf = new Map(rooms.map((r) => [r.room_id, r.campaign_id]));
  const cacheKey = `${adv}:${store}:boostnow`;
  const old = await db.prepare("SELECT data FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ?").get<{ data: { list?: LiveBoost[] } }>(bid, cacheKey);
  const list: LiveBoost[] = [
    ...all.map((x) => ({ ...x, campaign_id: campOf.get(x.room_id), day: day(0) })),
    ...(old?.data?.list ?? []).filter((x) => x.day === day(0) && !campOf.has(x.room_id)),
  ];
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, cacheKey, JSON.stringify({ rooms: [...new Set(rooms.map((r) => r.room_id))], list }));
  const got = all.filter((x) => x.mode === "viewer").map(({ room_id, budget, cost }) => ({ room_id, budget, cost }));
  if (!got.length) return;
  await db
    .prepare(
      `INSERT INTO tiktok_live_boost_snaps (brand_user_id, advertiser_id, room_id, captured_at, budget, cost)
       SELECT ?, ?, x.room_id, date_trunc('minute', now() AT TIME ZONE 'Asia/Kuala_Lumpur'), x.budget, x.cost
         FROM jsonb_to_recordset((?::text)::jsonb) AS x(room_id text, budget numeric, cost numeric)
         LEFT JOIN LATERAL (SELECT s.budget, s.cost FROM tiktok_live_boost_snaps s
                             WHERE s.brand_user_id = ? AND s.advertiser_id = ? AND s.room_id = x.room_id
                             ORDER BY s.captured_at DESC LIMIT 1) l ON true
        WHERE (l.budget, l.cost) IS DISTINCT FROM (x.budget, x.cost)
       ON CONFLICT (brand_user_id, advertiser_id, room_id, captured_at) DO UPDATE SET budget = EXCLUDED.budget, cost = EXCLUDED.cost`
    )
    .run(bid, adv, JSON.stringify(got), bid, adv);
}

/** LIVE Sekarang: the boosts last read for the rooms on air. rooms = rooms that were read (no entry in list = none set). DB only. */
export async function boostsNow(bid: number): Promise<{ rooms: string[]; list: LiveBoost[] }> {
  const rows = await db
    .prepare("SELECT data FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id LIKE '%:boostnow' AND fetched_at > now() - interval '30 minutes'")
    .all<{ data: { rooms: string[]; list: LiveBoost[] } }>(bid);
  return { rooms: rows.flatMap((r) => r.data?.rooms ?? []), list: rows.flatMap((r) => r.data?.list ?? []) };
}

/** Today's boosts per campaign. Max Delivery is left out for a campaign that runs on Max Delivery itself (it IS its budget). */
export function dayBoosts(list: LiveBoost[], noBid: (campaignId: string) => boolean): Map<string, { budget: number; cost: number }> {
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10), out = new Map<string, { budget: number; cost: number }>();
  for (const x of list) {
    if (!x.campaign_id || x.day !== today || (x.mode === "max" && noBid(x.campaign_id))) continue;
    const b = out.get(x.campaign_id) ?? { budget: 0, cost: 0 };
    out.set(x.campaign_id, { budget: r2(b.budget + x.budget), cost: r2(b.cost + x.cost) });
  }
  return out;
}

export type SheetLive = {
  id: string; account: string; nickname: string | null; type: string | null; start: string; end: string | null; running: boolean;
  /** Final (or so far) totals. gross = GMV Max; shop_gmv = Seller Center. null = the source has nothing for this LIVE. */
  target: number | null; gross: number | null; cost: number | null; shop_gmv: number | null;
  boost: { budget: number; cost: number } | null;
  /** [minutes since start, viewers, GMV that minute] — Seller Center, ended own LIVEs only. */
  minutes: [number, number, number][];
  /** [minutes since start, cost so far, gross revenue so far, LIVE views so far] — GMV Max readings. */
  ads: [number, number, number, number][];
  /** GMV Max LIVE views of the whole LIVE. */
  views: number | null;
  /** [minutes since start, boost budget, boost cost so far]. */
  boosts: [number, number, number][];
  /** GMV Max room of this LIVE, if any. */
  room: string | null;
  /** V.Boost typed by hand: slot start minute → budget (RM). */
  vboost: Record<string, number>;
};

/** V.Boost typed by hand in the Reporting Sheet. budget null = cleared. Kept under the GMV Max room id when there is one. */
export type VboostEdit = { live: string; room: string | null; minute: number; budget: number | null };
export async function saveVboost(bid: number, edits: VboostEdit[], by: number): Promise<void> {
  const ids = [...new Set(edits.flatMap((e) => (e.room ? [e.live, e.room] : [e.live])))];
  const own = await db
    .prepare(
      `SELECT live_id AS id FROM tiktok_shop_lives WHERE brand_user_id = ? AND live_id = ANY(?::text[])
       UNION SELECT room_id FROM tiktok_live_rooms WHERE brand_user_id = ? AND room_id = ANY(?::text[])`
    )
    .all<{ id: string }>(bid, ids, bid, ids);
  if (own.length !== ids.length) throw new Error("LIVE tidak dijumpai untuk brand ini.");
  // One statement, so a save is all or nothing.
  await db
    .prepare(
      `WITH x AS (SELECT * FROM jsonb_to_recordset((?::text)::jsonb) AS x(key text, alt text, minute int, budget numeric)),
            del AS (DELETE FROM live_sheet_vboost v USING x WHERE v.brand_user_id = ? AND v.minute = x.minute
                      AND ((v.live_key = x.key AND x.budget IS NULL) OR (v.live_key = x.alt AND x.alt <> x.key)))
       INSERT INTO live_sheet_vboost (brand_user_id, live_key, minute, budget, updated_by)
       SELECT ?, key, minute, budget, ? FROM x WHERE budget IS NOT NULL
       ON CONFLICT (brand_user_id, live_key, minute) DO UPDATE SET budget = EXCLUDED.budget, updated_by = EXCLUDED.updated_by, updated_at = now()`
    )
    .run(JSON.stringify(edits.map((e) => ({ key: e.room ?? e.live, alt: e.live, minute: e.minute, budget: e.budget }))), bid, bid, by);
}

export type SheetData = { date: string; days: { date: string; lives: number }[]; lives: SheetLive[]; ads_ready: boolean; boost_error: boolean };

const ms = (w: string) => Date.parse(`${w.slice(0, 19).replace(" ", "T")}Z`);

type RoomRow = {
  room_id: string; campaign_id: string; advertiser_id: string; store_id: string | null; acc: string | null; start: string; end: string | null;
  running: boolean; cost: number; gross: number; views: number; target: number | null; demo: boolean;
};

export async function liveSheet(bid: number, from: string, to: string, want: string | null): Promise<SheetData> {
  const days = await db
    .prepare(
      `SELECT to_char(d, 'YYYY-MM-DD') AS date, MAX(n)::int AS lives FROM (
         SELECT l.started_at::date AS d, COUNT(DISTINCT l.live_id) AS n FROM tiktok_shop_lives l
          WHERE l.brand_user_id = ? AND l.started_at >= ?::date AND l.started_at < ?::date + 1
            AND EXISTS (SELECT 1 FROM tiktok_shop_shops s WHERE s.brand_user_id = l.brand_user_id AND s.shop_id = l.shop_id AND s.selected)
          GROUP BY 1
         UNION ALL
         SELECT launched_at::date, COUNT(DISTINCT room_id) FROM tiktok_live_rooms
          WHERE brand_user_id = ? AND launched_at >= ?::date AND launched_at < ?::date + 1 GROUP BY 1) x
        GROUP BY d ORDER BY d DESC`
    )
    .all<{ date: string; lives: number }>(bid, from, to, bid, from, to);
  const date = want && want >= from && want <= to ? want : days[0]?.date ?? to;
  const shop = await db
    .prepare(
      `SELECT l.shop_id, l.live_id, l.account_type, l.creator_username AS acc, l.creator_nickname AS nick, l.started_at::text AS start,
              l.ended_at::text AS "end", l.ended_at IS NULL AS running, l.gmv::float8 AS gmv
         FROM tiktok_shop_lives l
        WHERE l.brand_user_id = ? AND l.started_at >= ?::date AND l.started_at < ?::date + 1
          AND EXISTS (SELECT 1 FROM tiktok_shop_shops s WHERE s.brand_user_id = l.brand_user_id AND s.shop_id = l.shop_id AND s.selected)`
    )
    .all<{ shop_id: string; live_id: string; account_type: string; acc: string | null; nick: string | null; start: string; end: string | null; running: boolean; gmv: number }>(bid, date, date);
  const rooms = await db
    .prepare(
      `SELECT r.room_id, r.campaign_id, r.advertiser_id, r.store_id, r.tt_account_name AS acc, r.launched_at::text AS start, r.ended_at::text AS "end",
              r.live_status = 'ONGOING' AS running, r.cost::float8 AS cost, r.gross_revenue::float8 AS gross, COALESCE(r.live_views, 0)::float8 AS views, r.demo, c.roas_bid::float8 AS target
         FROM tiktok_live_rooms r
         LEFT JOIN LATERAL (SELECT d.roas_bid FROM tiktok_gmv_campaign_daily d
                             WHERE d.brand_user_id = r.brand_user_id AND d.campaign_id = r.campaign_id AND d.advertiser_id = r.advertiser_id
                               AND d.stat_date <= ?::date AND d.stat_date >= ?::date - 7 AND d.roas_bid > 0
                             ORDER BY d.stat_date DESC LIMIT 1) c ON true
        WHERE r.brand_user_id = ? AND r.room_id IS NOT NULL AND r.launched_at >= ?::date AND r.launched_at < ?::date + 1`
    )
    .all<RoomRow>(date, date, bid, date, date);

  // One LIVE = the shop LIVE + its GMV Max room(s): same id, else same account starting within 15 min.
  const byRoom = new Map<string, RoomRow[]>();
  for (const r of rooms) byRoom.set(r.room_id, [...(byRoom.get(r.room_id) ?? []), r]);
  const used = new Set<string>();
  const items: { s: (typeof shop)[number] | null; rid: string | null; rs: RoomRow[] }[] = [];
  for (const s of shop) {
    let rid: string | null = byRoom.has(s.live_id) && !used.has(s.live_id) ? s.live_id : null;
    if (!rid) for (const [id, rs] of byRoom)
      if (!used.has(id) && !shop.some((x) => x.live_id === id) && [key(s.acc), key(s.nick)].includes(key(rs[0].acc)) && Math.abs(ms(rs[0].start) - ms(s.start)) <= 15 * 60_000) { rid = id; break; }
    if (rid) used.add(rid);
    items.push({ s, rid, rs: rid ? byRoom.get(rid)! : [] });
  }
  for (const [id, rs] of byRoom) if (!used.has(id)) items.push({ s: null, rid: id, rs });

  const rids = items.map((x) => x.rid).filter((x): x is string => !!x);
  const lids = shop.map((x) => x.live_id);
  const minutes = lids.length
    ? await db
        .prepare(
          `SELECT live_id, minute_at::text AS at, viewers::int AS v, gmv::float8 AS g FROM tiktok_shop_live_minutes
            WHERE brand_user_id = ? AND shop_id = ANY(?::text[]) AND live_id = ANY(?::text[]) ORDER BY live_id, minute_at`
        )
        .all<{ live_id: string; at: string; v: number; g: number }>(bid, [...new Set(shop.map((x) => x.shop_id))], lids)
    : [];
  const snaps = rids.length
    ? await db
        .prepare(
          `SELECT room_id, campaign_id, captured_at::text AS at, cost::float8 AS c, gross_revenue::float8 AS g, COALESCE(live_views, 0)::float8 AS v FROM tiktok_live_room_snaps
            WHERE brand_user_id = ? AND room_id = ANY(?::text[]) ORDER BY room_id, captured_at`
        )
        .all<{ room_id: string; campaign_id: string; at: string; c: number; g: number; v: number }>(bid, rids)
    : [];
  const bsnaps = rids.length
    ? await db
        .prepare(
          `SELECT room_id, captured_at::text AS at, budget::float8 AS b, cost::float8 AS c FROM tiktok_live_boost_snaps
            WHERE brand_user_id = ? AND room_id = ANY(?::text[]) ORDER BY room_id, captured_at`
        )
        .all<{ room_id: string; at: string; b: number; c: number }>(bid, rids)
    : [];
  const typed = items.length
    ? await db
        .prepare("SELECT live_key, minute, budget::float8 AS b FROM live_sheet_vboost WHERE brand_user_id = ? AND live_key = ANY(?::text[])")
        .all<{ live_key: string; minute: number; b: number }>(bid, [...new Set([...rids, ...lids])])
    : [];
  const boost = await boostTotals(bid, date, rooms.filter((r) => !r.demo && r.cost > 0));

  const group = <T,>(xs: T[], k: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of xs) { const a = m.get(k(x)); if (a) a.push(x); else m.set(k(x), [x]); } return m; };
  const mm = group(minutes, (x) => x.live_id), sm = group(snaps, (x) => x.room_id), bm = group(bsnaps, (x) => x.room_id);
  const lives = items.map(({ s, rid, rs }): SheetLive => {
    const start = s?.start ?? rs[0].start, t0 = ms(start);
    const at = (w: string) => Math.max(0, Math.round((ms(w) - t0) / 60_000));
    const lead = [...rs].sort((a, b) => b.cost - a.cost)[0];
    // Several campaigns can run one LIVE: at each reading, the latest total of every campaign, added up.
    const last = new Map<string, [number, number, number]>();
    const ads: [number, number, number, number][] = [];
    for (const x of rid ? sm.get(rid) ?? [] : []) {
      last.set(x.campaign_id, [x.c, x.g, x.v]);
      const row: [number, number, number, number] = [at(x.at), 0, 0, 0];
      for (const [c, g, v] of last.values()) { row[1] += c; row[2] += g; row[3] += v; }
      row[1] = r2(row[1]); row[2] = r2(row[2]);
      if (ads.length && ads[ads.length - 1][0] === row[0]) ads[ads.length - 1] = row; else ads.push(row);
    }
    const bs = (rid ? bm.get(rid) ?? [] : []).map((x): [number, number, number] => [at(x.at), r2(x.b), r2(x.c)]);
    // Demo LIVEs (labelled DEMO on the page) get a sample boost: RM50, 8% of the spend.
    const demo = !!lead?.demo && lead.cost > 0;
    if (demo) for (const x of ads) bs.push([x[0], 50, r2(Math.min(50, x[1] * 0.08))]);
    const tot = demo ? { budget: 50, cost: r2(Math.min(50, lead.cost * 0.08)) } : rid ? boost.rooms.get(rid) : undefined;
    const lastB = bs[bs.length - 1];
    return {
      id: s?.live_id ?? rid!, account: s?.acc || rs[0]?.acc || "—", nickname: s?.nick ?? null, type: s?.account_type ?? null,
      start, end: s ? s.end : rs.every((r) => r.end) ? rs.map((r) => r.end!).sort().pop()! : null,
      running: s ? s.running : rs.some((r) => r.running),
      target: lead?.target ?? null,
      gross: rs.length ? r2(rs.reduce((a, r) => a + r.gross, 0)) : null, cost: rs.length ? r2(rs.reduce((a, r) => a + r.cost, 0)) : null,
      views: rs.length ? rs.reduce((a, r) => a + r.views, 0) : null,
      shop_gmv: s ? s.gmv : null,
      boost: tot || lastB ? { budget: Math.max(tot?.budget ?? 0, lastB?.[1] ?? 0), cost: Math.max(tot?.cost ?? 0, lastB?.[2] ?? 0) } : null,
      minutes: (s ? mm.get(s.live_id) ?? [] : []).map((x) => [at(x.at), x.v, r2(x.g)]),
      ads, boosts: bs, room: rid,
      vboost: Object.fromEntries([s?.live_id, rid].flatMap((k) => typed.filter((x) => x.live_key === k).map((x) => [x.minute, x.b]))),
    };
  });
  lives.sort((a, b) => a.start.localeCompare(b.start));
  return { date, days, lives, ads_ready: rooms.length > 0, boost_error: boost.error };
}

/** Viewer Boost totals of one day's rooms: one TikTok read per ad account, kept (5 min for a day still moving, for good after). */
async function boostTotals(bid: number, date: string, rooms: RoomRow[]): Promise<{ rooms: Map<string, Boost>; error: boolean }> {
  const out = new Map<string, Boost>();
  let error = false;
  const advs = [...new Set(rooms.filter((r) => r.store_id).map((r) => `${r.advertiser_id}|${r.store_id}`))];
  if (!advs.length) return { rooms: out, error };
  const conn = await db
    .prepare("SELECT access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ? AND NOT demo AND disconnected_at IS NULL")
    .get<{ access_token_enc: string | null }>(bid);
  const links = await db
    .prepare("SELECT advertiser_id, currency FROM tiktok_ads_links WHERE brand_user_id = ?")
    .all<{ advertiser_id: string; currency: string | null }>(bid);
  const rates = await rateMap(bid);
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const next = new Date(Date.parse(`${date}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);
  const moving = next >= today;
  await withTtContext(bid, "ui", 25_000, async () => {
    for (const k of advs) {
      const [adv, store] = k.split("|");
      const mine = rooms.filter((r) => r.advertiser_id === adv && r.store_id === store);
      const ck = `${adv}:boost:${date}`;
      const hit = await db
        .prepare("SELECT data, fetched_at < now() - interval '5 minutes' AS old FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ?")
        .get<{ data: { rooms: Boost[]; final: boolean }; old: boolean }>(bid, ck);
      let list = hit?.data?.rooms ?? null;
      if (!hit || (!hit.data.final && hit.old)) {
        const cur = links.find((l) => l.advertiser_id === adv)?.currency ?? HOME_CURRENCY;
        const fx = cur === HOME_CURRENCY ? null : rates.has(cur) ? { currency: cur, per_myr: rates.get(cur)! } : undefined;
        if (conn?.access_token_enc && fx !== undefined) {
          try {
            list = await readBoosts(decryptToken(conn.access_token_enc), adv, store, [...new Set(mine.map((r) => r.campaign_id))],
              [...new Set(mine.map((r) => r.room_id))], date, next <= today ? next : date, fx);
            await db
              .prepare(
                `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
                 ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
              )
              .run(bid, ck, JSON.stringify({ rooms: list, final: !moving }));
          } catch (e: any) {
            console.error("[live-sheet boost]", String(e?.message || e).slice(0, 160));
            error = true;
          }
        }
      }
      for (const b of list ?? []) out.set(b.room_id, b);
    }
  });
  return { rooms: out, error };
}

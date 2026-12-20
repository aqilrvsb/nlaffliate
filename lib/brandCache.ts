import db from "@/lib/db";
import { serverLang } from "@/lib/i18nServer";

/**
 * Per-instance read cache for the Brand dashboard's aggregate APIs (data / stats / shop).
 *
 * Why: every view repeats the same base work (connection, shop, fx…) and the
 * heavy views (shop lives, report, affreport) are pure functions of the synced
 * tables. Under concurrency they queue behind lib/db.ts's 2-connection gate, so
 * the same brand opening several tabs — or several staff of one brand — paid for
 * the same queries over and over.
 *
 * Correctness: an entry is only served while the brand's *sync stamp* is
 * unchanged. The stamp is built from the columns every sync / live pull /
 * history run / name-mapping / FX edit already writes, so a sync invalidates the
 * cache without any writer having to know about it. Stamps are re-read at most
 * every STAMP_MS per brand per instance; writes on this instance drop the brand's
 * entries at once (dropBrandCache). TTL_MS bounds staleness even for a writer the
 * stamp doesn't see.
 *
 * Concurrent identical requests share one computation (in-flight dedupe).
 * Only 200 responses are kept. Memory is capped at MAX_BYTES (oldest evicted).
 */
const TTL_MS = 60_000;
const STAMP_MS = 5_000;
const MAX_BYTES = 48 * 1024 * 1024;

type Entry<T> = { at: number; stamp: string; size: number; p: Promise<T> };
type Store = { values: Map<string, Entry<unknown>>; stamps: Map<number, Stamp>; bytes: number };

const g = globalThis as unknown as { _brandCache?: Store };
const store: Store = (g._brandCache ??= { values: new Map(), stamps: new Map(), bytes: 0 });

/**
 * The synced data's inputs as one comparable string; `ref` is the brand id ("?" or a column).
 * Shared by this cache and the pre-aggregates (lib/brandAgg.ts) so both react to the same writes.
 * Every part is COALESCEd so a NULL can never shift the others.
 */
export function dataStampSql(ref: string): string {
  return `concat_ws('|',
    COALESCE((SELECT MAX(GREATEST(last_sync_at, last_deep_sync_at, last_week_sync_at, connected_at, accounts_checked_at, sync_lock_until, disconnected_at))
       FROM tiktok_ads_connections WHERE brand_user_id = ${ref})::text, '-'),
    COALESCE((SELECT COUNT(*) || '#' || COUNT(*) FILTER (WHERE selected) FROM tiktok_ads_links WHERE brand_user_id = ${ref}), '-'),
    COALESCE((SELECT MAX(GREATEST(last_sync_at, last_recent_sync_at, connected_at, revoked_at, sync_lock_until, last_token_refresh_at))
       FROM tiktok_shop_connections WHERE brand_user_id = ${ref})::text, '-'),
    COALESCE((SELECT string_agg(shop_id, ',' ORDER BY shop_id) FROM tiktok_shop_shops WHERE brand_user_id = ${ref} AND selected), '-'),
    COALESCE((SELECT pulled_at FROM brand_live_pulls WHERE brand_user_id = ${ref})::text, '-'),
    COALESCE((SELECT MAX(started_at) FROM brand_sync_runs WHERE brand_user_id = ${ref})::text, '-'),
    COALESCE((SELECT MAX(updated_at) || '#' || COUNT(*) FROM brand_fx_rates WHERE brand_user_id = ${ref}), '-'))`;
}
const DATA_PARAMS = 7;

// s = every input that changes what a Brand read returns (data + name mappings);
// a = the data part the pre-aggregates are built from; st / sr = the stored pre-aggregate's stamp / ads-ready flag.
const STAMP_SQL = `
  SELECT concat_ws('|', x.a, x.n) AS s, x.a, g.stamp AS st, g.ads_ready AS sr
    FROM (SELECT ${dataStampSql("?")} AS a,
                 COALESCE((SELECT MAX(updated_at) || '#' || COUNT(*) FROM brand_account_names WHERE brand_user_id = ?), '-') AS n) x
    LEFT JOIN brand_agg_state g ON g.brand_user_id = ?`;

type StampRow = { s: string; a: string; st: string | null; sr: boolean | null };
type Stamp = { at: number; p: Promise<StampRow> };

function brandStamp(bid: number): Promise<StampRow> {
  const now = Date.now();
  const s = store.stamps.get(bid);
  if (s && now - s.at < STAMP_MS) return s.p;
  const p = db
    .prepare(STAMP_SQL)
    .get<StampRow>(...Array(DATA_PARAMS + 2).fill(bid))
    .then((r) => ({ s: r?.s ?? "", a: r?.a ?? "", st: r?.st ?? null, sr: r?.sr ?? null }));
  store.stamps.set(bid, { at: now, p });
  p.catch(() => {
    if (store.stamps.get(bid)?.p === p) store.stamps.delete(bid);
  });
  return p;
}

/** The brand's data stamp read right now (no memo): what a pre-aggregate build is tagged with. */
export async function dataStampNow(bid: number, q?: (sql: string, ...params: any[]) => Promise<any[]>): Promise<string> {
  const sql = `SELECT ${dataStampSql("?")} AS a`;
  const params = Array(DATA_PARAMS).fill(bid);
  const row = q ? (await q(sql, ...params))[0] : await db.prepare(sql).get<{ a: string }>(...params);
  return row?.a ?? "";
}

/**
 * True while the brand's stored pre-aggregate was built from its current data (and, when
 * `ready` is given, with the same Organik/Iklan readiness). Read with the cache stamp, so it
 * costs no extra query; any doubt (no row, error) → false → callers compute from the source tables.
 */
export async function aggUsable(bid: number, ready?: boolean): Promise<boolean> {
  try {
    const r = await brandStamp(bid);
    return !!r.st && r.st === r.a && (ready === undefined || r.sr === ready);
  } catch {
    return false;
  }
}

function forget(key: string, e?: Entry<unknown>) {
  const cur = store.values.get(key);
  if (!cur || (e && cur !== e)) return;
  store.values.delete(key);
  store.bytes -= cur.size;
}

function evict() {
  const now = Date.now();
  for (const [k, e] of store.values) {
    if (store.bytes <= MAX_BYTES && now - e.at < TTL_MS) break;
    if (e.size > 0 || now - e.at >= TTL_MS) forget(k, e); // never drop an in-flight entry for space
  }
}

/**
 * Memoise one brand-scoped value. `key` must include everything the value
 * depends on besides the brand (view, range, language…). `sizeOf` lets callers
 * account large values against MAX_BYTES; `keep` decides whether a result may be
 * cached at all.
 */
export async function memoBrand<T>(
  bid: number,
  key: string,
  compute: () => Promise<T>,
  opts: { sizeOf?: (v: T) => number; keep?: (v: T) => boolean } = {}
): Promise<T> {
  const k = `${bid}|${key}`;
  let stamp: string;
  try {
    stamp = (await brandStamp(bid)).s;
  } catch {
    return compute(); // stamp unreadable → no caching, never a failure
  }
  const hit = store.values.get(k) as Entry<T> | undefined;
  if (hit && hit.stamp === stamp && Date.now() - hit.at < TTL_MS) {
    try {
      return await hit.p;
    } catch {
      /* that computation failed — compute afresh below */
    }
  }
  if (hit) forget(k, hit);
  const e: Entry<T> = { at: Date.now(), stamp, size: 0, p: compute() };
  store.values.set(k, e);
  let v: T;
  try {
    v = await e.p;
  } catch (err) {
    forget(k, e);
    throw err;
  }
  if (opts.keep && !opts.keep(v)) forget(k, e);
  else if (store.values.get(k) === e) {
    e.size = Math.max(1, opts.sizeOf?.(v) ?? 1024);
    store.bytes += e.size;
    evict();
  }
  return v;
}

type Snap = { status: number; body: string; type: string };

/**
 * Serve a Brand GET from the cache: the whole JSON response, keyed by brand +
 * viewer language + path + every query parameter. Non-200 answers are shared
 * with requests already waiting on them but never kept.
 */
export async function brandCached(bid: number, req: Request, compute: () => Promise<Response>): Promise<Response> {
  const url = new URL(req.url);
  const q = [...url.searchParams.entries()].sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1));
  const key = `res|${serverLang(url.searchParams.get("lang"))}|${url.pathname}?${new URLSearchParams(q)}`;
  let fresh = false;
  const snap = await memoBrand<Snap>(
    bid,
    key,
    async () => {
      fresh = true;
      const r = await compute();
      return { status: r.status, body: await r.text(), type: r.headers.get("content-type") || "application/json" };
    },
    { sizeOf: (s) => s.body.length * 2, keep: (s) => s.status === 200 }
  );
  return new Response(snap.body, {
    status: snap.status,
    headers: { "content-type": snap.type, "cache-control": "private, no-store", "x-brand-cache": fresh ? "MISS" : "HIT" },
  });
}

/** Drop this brand's cached reads on this instance (call after a brand-side write). */
export function dropBrandCache(bid: number) {
  store.stamps.delete(bid);
  const pre = `${bid}|`;
  for (const k of [...store.values.keys()]) if (k.startsWith(pre)) forget(k);
}

import db from "@/lib/db";
import { brandCatalogue } from "@/lib/brand";
import { joinedLives } from "@/lib/brandAgg";
import { accKey } from "@/lib/affiliateLabels";
import { WA_GATEWAY_DEFAULT, waGateway } from "@/lib/waGateway";
import { decryptToken } from "@/lib/tiktokAds";
import { freshenLiveRooms, type RoomTarget } from "@/lib/tiktokSync";
import { liveRoas, liveRoasText } from "@/lib/liveRoas";
import { DEVICE_SQL } from "@/lib/waDefaultDevice";
import { accountNickKey, accountProducts } from "@/lib/shopCreatorProducts";

/**
 * "Report LIVE" to WhatsApp groups through the PeningBot gateway (its admin device).
 *
 * One config (wa_live_reports) per brand = its TikTok @accounts, its WhatsApp groups, its LIVE
 * schedule (windows such as 08:00–10:00, 11:00–13:00, 15:00–17:00) and its PeningBot instance.
 *   - Inside a window, every 30 minutes (08:30, 09:00, 09:30): the listed accounts on air, plus any
 *     that ended since the previous report (their final numbers, once). An account that starts
 *     late is simply in the next report. Nobody LIVE → nothing sent. Outside the windows: nothing.
 *   - At the window's end (e.g. 10:00 sharp): "REPORT TAMAT LIVE 10 PAGI" with every listed LIVE of
 *     the window; one still on air goes in with its numbers so far (owner: send on time, follow the
 *     majority, don't wait for a host who runs over). See decide().
 *   - One block per account (a restarted LIVE is summed). Numbers are per LIVE, from its start.
 *   - Same figures as Report LIVE / LIVE Sekarang: View = GMV Max LIVE views when the LIVE has an
 *     ad match, else Seller Center views; Spend = matched GMV Max; ROAS = TikTok's GMV Max ROI
 *     (gross ÷ spend), or sales ÷ spend marked "(anggaran)" while TikTok's gross has not arrived
 *     (lib/liveRoas.ts; owner 22-12-2026), Spend 0 → 0;
 *     GMV = Seller Center Total Sales, on air too (= TikTok LIVE Dashboard "Attributed GMV"; GMV Max
 *     Gross is pre-discount and only used for a LIVE Seller Center has no row for yet).
 * mode: off | preview (built + logged, nothing sent) | send.
 * Gateway rules (PeningBot): POST /api/send device_id + number (group JID) + message; status:false
 * = failure; retry only "device not connected" / "device is starting", never a timeout (a send
 * is not idempotent). Each brand's report sends from its own PeningBot instance (device_enc,
 * AES-GCM; set by the brand in Profile, shown only to that brand), or with default_device from
 * QASTCADE's instance (lib/waDefaultDevice.ts, read at send time, never shown); never logged.
 *
 * kind (owner 27-12-2026): "list" = the above (listed accounts + LIVE schedule, QASTCADE).
 * "all" = "Semua LIVE": EVERY LIVE of the brand's shop, no account list and no schedule (HARIKA:
 * 37–71 affiliate accounts a day, almost round the clock). When a LIVE starts it gets 6 report
 * times of its own — 30 min, 1 h, 1 h 30, 2 h, 2 h 30, 3 h after its start (owner: up to 3 h) — and
 * REPORT TAMAT when it ends; a
 * LIVE that ends early cancels its remaining times. Light by design: each brand is looked at once
 * per 10 minutes (allTick, offset by brand id so brands don't share a minute), from rows the LIVE
 * pull already wrote (wa_live_jobs = each LIVE's next report time); nothing due → nothing built.
 * Report times that fall in the same 10 minutes go out as ONE message (same blocks as above);
 * a single account gets a short title ("UPDATE LIVE", "LIVE TAMAT"); each block also has
 * "Start Pukul" and "Tempoh Live". See runAll().
 */

/** Gateway base URL (lib/waGateway.ts, shared with the account messages); re-exported unchanged. */
export { WA_GATEWAY_DEFAULT, waGateway };
const SLOT_MS = 30 * 60_000;
/** A retryable group send is tried again on a later tick, up to this long after the first try. */
const RETRY_WINDOW_MS = 10 * 60_000;
const MAX_ATTEMPTS = 2;

/** product ("Semua LIVE"): the group gets only the LIVEs of that product (routeItems); none = every LIVE. */
export type WaGroup = { jid: string; name: string; product?: string | null };
export type WaReportCfg = {
  id: number; brand_user_id: number; name: string; accounts: string[]; groups: WaGroup[];
  mode: "off" | "preview" | "send"; schedule: WaWindow[]; last_slot: string | null;
  /** "list" = listed accounts on a LIVE schedule; "all" = every LIVE of the shop (runAll). */
  kind: WaKind;
  /** "Produk" when the account's product is not learned yet (lib/shopCreatorProducts: its LIVE sales by product,
   *  T+1); empty = the catalogue brand named in the campaign (as Report LIVE). */
  product: string | null;
  /** The PeningBot instance (device) id it sends from, encrypted: its own, or the default one
   *  (DEVICE_SQL); null = not set (nothing is sent). */
  device_enc: string | null;
};
export type WaKind = "list" | "all";
type DataCfg = Pick<WaReportCfg, "brand_user_id" | "accounts" | "product"> & { kind?: WaKind };
export type Item = {
  key: string; acc: string; start: string; end: string | null; onAir: boolean;
  views: number; spend: number; gross: number; gmv: number; product: string;
  /** Seller Center nickname (GMV Max rooms go by the display name). */
  nick: string | null;
  /** Seconds since its GMV Max room was last read from TikTok (null = no room / no ads). */
  age: number | null;
  /** How long this LIVE has run: on air = now − start, ended = end − start (a restart sums its sessions). */
  secs: number;
};

/* ── Time: Malaysia wall clock as "UTC" milliseconds ─────────────── */

const wallMs = (s: string) => Date.parse(`${s.replace(" ", "T").slice(0, 19)}Z`);
const nowWall = () => Date.now() + 8 * 3600_000;
const wallStr = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** "8:30 MALAM", "10 PAGI", "12:30 TENGAH HARI", "2 PETANG" — Malaysia time of a slot.
 *  `minutes`: always with minutes ("2:00 PETANG", the "Start Pukul" line). */
export function slotLabel(ms: number, minutes = false): string {
  const d = new Date(ms);
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  const hm = (x: number) => (m || minutes ? `${x}:${String(m).padStart(2, "0")}` : `${x}`);
  if (h === 0) return `${hm(12)} TENGAH MALAM`;
  if (h < 12) return `${hm(h)} PAGI`;
  if (h === 12) return `${hm(12)} TENGAH HARI`;
  if (h < 19) return `${hm(h - 12)} PETANG`;
  return `${hm(h - 12)} MALAM`;
}

/* ── Formatting (the owner's template) ───────────────────────────── */

const money = (n: number) =>
  n > 0
    ? `RM${n.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(Math.round(n * 100) / 100) ? 0 : 2, maximumFractionDigits: 2 })}`
    : "RM0";
/**
 * Spend RM0 = the LIVE's GMV Max ads are not running → flag it so the marketer acts.
 * WhatsApp text has no background colour; a red square + bold caps is the closest it renders.
 */
export const SPEND_ALERT = "🟥 *SPEND X JALAN*";
const spendFmt = (n: number) =>
  n >= 0.005 ? `RM${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : `RM0 ${SPEND_ALERT}`;
const viewsFmt = (n: number) => {
  const v = Math.round(n);
  if (v < 1000) return String(v);
  return `${(v / 1000).toFixed(2).replace(/\.?0+$/, "")}K`;
};
/** "2j 15m" / "45m" (EN "2h 15m"): the LIVE's duration, whole minutes. */
export const durFmt = (secs: number) => {
  const m = Math.max(0, Math.floor(secs / 60));
  return m >= 60 ? `${Math.floor(m / 60)}j ${m % 60}m` : `${m}m`;
};
/** Seconds a LIVE has run at wall time `now`: on air → now − start, ended → end − start (never past now). */
const liveSecs = (start: string | null, end: string | null, onAir: boolean, now: number) => {
  if (!start) return 0;
  const stop = onAir || !end ? now : Math.min(wallMs(end), now);
  return Math.max(0, (stop - wallMs(start)) / 1000);
};
/** The gateway turns "[BUTTON:" / "[LINK:" into WhatsApp buttons — never let data produce them. */
const safe = (s: string) => s.replace(/\[(?=\s*(BUTTON|LINK)\s*:)/gi, "(");

/** One block per account: an account with two LIVEs in the window (a restart) is summed. */
function byAccount(items: Item[]): Item[] {
  const m = new Map<string, Item>();
  for (const i of items) {
    const k = accKey(i.acc);
    const a = m.get(k);
    if (!a) { m.set(k, { ...i }); continue; }
    a.views += i.views; a.spend += i.spend; a.gross += i.gross; a.gmv += i.gmv;
    a.secs += i.secs; // a restart: the sessions' durations, not first start → last end
    a.onAir ||= i.onAir;
    a.age = a.age == null ? i.age : i.age == null ? a.age : Math.max(a.age, i.age);
    a.nick ??= i.nick;
    if (a.product === "—") a.product = i.product;
  }
  return [...m.values()];
}

/** A session that was no real LIVE: a blip under a minute (inspirasi_sihat7 21-12-2026: 23 s,
 *  0 views), not on air now, no views / spend / sales. Owner 21-12-2026: such accounts are left out
 *  of the report entirely (liveItems drops them), so the red SPEND X JALAN alarm only ever shows for
 *  an account that really was LIVE with RM0 spend, and a slot with nobody really LIVE sends nothing. */
const notLive = (i: Item) =>
  !i.onAir && i.secs < 60 && i.views < 1 && i.spend < 0.005 && i.gmv < 0.005 && i.gross < 0.005;

/** `short`: the title when the report has ONE account ("Semua LIVE": "UPDATE LIVE", "LIVE TAMAT").
 *  `withStart` ("Semua LIVE", owner 27-12-2026: "LIVE 1 JAM" read as a LIVE at 1 o'clock): each block
 *  also says when the LIVE started, and its duration line reads "Tempoh Live". */
export function reportText(slotMs: number, items: Item[], final = false, short?: string, withStart = false): string {
  const d = new Date(slotMs);
  const list = byAccount(items).filter((i) => !notLive(i));
  const title = short && list.length === 1
    ? short
    : `REPORT ${final ? "TAMAT " : ""}LIVE ${slotLabel(slotMs)} (${d.getUTCDate()}/${d.getUTCMonth() + 1})`;
  const blocks = list.map((i) =>
    [
      `Produk: ${i.product}`,
      `Acc : ${i.acc}`,
      ...(withStart
        ? [`Start Pukul: ${slotLabel(wallMs(i.start), true)}`, `Tempoh Live: ${durFmt(i.secs)}`, `Views : ${viewsFmt(i.views)}`]
        : [`Views : ${viewsFmt(i.views)}`, `Tempoh: ${durFmt(i.secs)}`]),
      `Spend: ${spendFmt(i.spend)}`,
      `GMV: ${money(i.gmv)}`,
      `ROAS: ${liveRoasText(liveRoas(i.gross, i.gmv, i.spend))}`,
    ].join("\n")
  );
  return safe([title, ...blocks].join("\n\n"));
}

/* ── Data: the listed accounts' LIVEs (today + yesterday for past-midnight LIVEs) ── */

/** Same rule as the Brand dashboard: the catalogue brand named in the campaign, else the first. */
function productName(name: string | null | undefined, catalogue: { name: string; own?: boolean }[]): string {
  const real = catalogue.filter((c) => !c.own);
  const n = (name || "").toLowerCase();
  const hit = real.find((c) => n.includes(c.name.toLowerCase()));
  return (hit ?? real[0])?.name?.toUpperCase() ?? "—";
}

/** kind "all": every account of the shop's LIVEs (no list); else only the listed accounts. */
export async function liveItems(cfg: DataCfg): Promise<Item[]> {
  const all = cfg.kind === "all";
  const want = new Set(cfg.accounts.map(accKey).filter(Boolean));
  if (!all && !want.size) return [];
  const now = nowWall();
  const today = wallStr(now).slice(0, 10), yest = wallStr(now - 86_400_000).slice(0, 10);
  const fixed = (cfg.product || "").trim().toUpperCase();
  const catalogue = fixed ? [{ name: fixed }] : await brandCatalogue(cfg.brand_user_id);
  // Each account's product from its own LIVE sales (latest day, last 7 days) — wins over the fixed text, which
  // stays the fallback for a new account / one with no LIVE sales yet.
  const learned = await accountProducts(cfg.brand_user_id).catch(() => new Map<string, string>());
  const learnedOf = (...names: (string | null | undefined)[]) => {
    for (const n of names) { const v = learned.get(accountNickKey(n)); if (v) return v; }
    return null;
  };
  const lives = (await joinedLives(cfg.brand_user_id, yest, today))
    .filter((l) => all || want.has(accKey(l.creator_username)) || want.has(accKey(l.creator_nickname)));
  if (all) for (const l of lives) { const u = accKey(l.creator_username) || accKey(l.creator_nickname); if (u) want.add(u); }
  // GMV Max rooms on air (near real time; the shop list lags a few minutes and its GMV more).
  // One row per LIVE: TikTok reports a room once per campaign / ad account running on it (often an
  // idle RM0 row beside the one that spends), so spend / gross are summed and the spending
  // campaign names the product — otherwise whichever row came first decided the report.
  const rooms = await db
    .prepare(
      `SELECT room_id,
              (array_agg(tt_account_name ORDER BY cost DESC NULLS LAST))[1] AS tt_account_name,
              (array_agg(campaign_name ORDER BY cost DESC NULLS LAST))[1] AS campaign_name,
              (array_agg(live_name ORDER BY cost DESC NULLS LAST))[1] AS live_name,
              to_char(MIN(launched_at), 'YYYY-MM-DD HH24:MI:SS') AS start,
              MAX(live_views)::float8 AS views, SUM(cost)::float8 AS cost, SUM(gross_revenue)::float8 AS gross,
              EXTRACT(EPOCH FROM now() - MAX(synced_at))::float8 AS age
         FROM tiktok_live_rooms
        WHERE brand_user_id = ? AND NOT demo AND live_status = 'ONGOING'
          AND synced_at > now() - interval '45 minutes'
        GROUP BY room_id`
    )
    .all<{ room_id: string; tt_account_name: string | null; campaign_name: string | null; live_name: string | null; start: string | null; views: number; cost: number; gross: number; age: number }>(cfg.brand_user_id);
  // Names a listed account goes by (GMV Max rooms use the display name).
  const alias = new Map<string, string>();
  for (const a of want) alias.set(a, a);
  for (const l of lives) {
    const u = accKey(l.creator_username);
    if (u && want.has(u) && l.creator_nickname) alias.set(accKey(l.creator_nickname), u);
  }
  const near = (a: string | null, b: string | null) => !!a && !!b && Math.abs(wallMs(a) - wallMs(b)) <= 15 * 60_000;
  const used = new Set<string>();
  const out: Item[] = [];
  for (const l of lives) {
    const acc = accKey(l.creator_username) || accKey(l.creator_nickname);
    const r = rooms.find((x) => !used.has(x.room_id) && x.room_id === l.live_id)
      ?? rooms.find((x) => !used.has(x.room_id) && alias.get(accKey(x.tt_account_name)) === acc && near(x.start, l.started_at));
    if (r) used.add(r.room_id);
    // A shop LIVE with no end yet, started within 12 h (older = stale, not on air).
    const onAir = !l.ended_at && now - wallMs(l.started_at) < 12 * 3600_000;
    const matched = !!l.ad_match;
    const views = Math.max(r?.views ?? 0, matched && l.ad_views > 0 ? l.ad_views : l.views);
    const spend = Math.max(matched ? l.ad_cost : 0, r?.cost ?? 0);
    const gross = Math.max(matched ? l.ad_gmv : 0, r?.gross ?? 0);
    out.push({
      key: `s${l.live_id}`, acc: l.creator_username || l.creator_nickname || acc, start: l.started_at, end: l.ended_at,
      // GMV = Seller Center (= TikTok LIVE Dashboard "Attributed GMV"), on air too: GMV Max gross is
      // the pre-discount price and always ran higher (RM1,000 vs RM800).
      onAir, views, spend, gross, gmv: l.gmv,
      product: learnedOf(l.creator_nickname, r?.tt_account_name) ?? productName(l.campaign_name ?? r?.campaign_name ?? r?.live_name, catalogue),
      nick: l.creator_nickname ?? null, age: r ? Number(r.age) : null,
      secs: liveSecs(l.started_at, l.ended_at, onAir, now),
    });
  }
  // A room the shop list has not caught up with yet (first minutes of a LIVE).
  for (const r of rooms) {
    if (used.has(r.room_id) || !r.start) continue;
    const acc = alias.get(accKey(r.tt_account_name)) ?? (all ? accKey(r.tt_account_name) || undefined : undefined);
    if (!acc) continue;
    out.push({
      key: `r${r.room_id}`, acc, start: r.start, end: null, onAir: true,
      views: r.views, spend: r.cost, gross: r.gross, gmv: r.gross,
      product: learnedOf(r.tt_account_name) ?? productName(r.campaign_name || r.live_name, catalogue),
      nick: r.tt_account_name, age: Number(r.age), secs: liveSecs(r.start, null, true, now),
    });
  }
  return out.filter((i) => !notLive(i)).sort((a, b) => a.start.localeCompare(b.start) || a.acc.localeCompare(b.acc));
}

/**
 * The GMV Max LIVE campaigns behind the on-air accounts of a report: rooms already known (by room id =
 * Seller Center LIVE id), plus today's LIVE campaigns under the account's name (a LIVE whose room we
 * have not seen yet). At most 20.
 */
export async function reportTargets(bid: number, items: Item[]): Promise<RoomTarget[]> {
  const on = items.filter((i) => i.onAir);
  if (!on.length) return [];
  const accs = new Set(on.map((i) => accKey(i.acc)));
  const alias = new Map<string, string>();
  for (const i of on) {
    alias.set(accKey(i.acc), accKey(i.acc));
    if (i.nick) alias.set(accKey(i.nick), accKey(i.acc));
  }
  const roomIds = on.map((i) => i.key.slice(1));
  const today = wallStr(nowWall()).slice(0, 10);
  const rows = await db
    .prepare(
      `SELECT DISTINCT ON (advertiser_id, store_id, campaign_id) advertiser_id, store_id, campaign_id, campaign_name, tt_account_name, by_room
         FROM (SELECT advertiser_id, store_id, campaign_id, campaign_name, tt_account_name, synced_at, true AS by_room
                 FROM tiktok_live_rooms
                WHERE brand_user_id = ? AND NOT demo AND room_id = ANY(?::text[])
               UNION ALL
               SELECT advertiser_id, store_id, campaign_id, campaign_name, tt_account_name, synced_at, false
                 FROM tiktok_gmv_campaign_daily
                WHERE brand_user_id = ? AND NOT demo AND promotion_type = 'LIVE' AND stat_date = ?::date
                  AND (cost > 0 OR live_views > 0)
                  AND lower(btrim(ltrim(tt_account_name, '@'))) = ANY(?::text[])) x
        ORDER BY advertiser_id, store_id, campaign_id, by_room DESC, synced_at DESC`
    )
    .all<RoomTarget & { by_room: boolean }>(bid, roomIds, bid, today, [...alias.keys()]);
  // A room found by its id belongs to an on-air LIVE; a campaign row only when its account is one of them.
  return rows
    .filter((r) => r.by_room || accs.has(alias.get(accKey(r.tt_account_name)) ?? ""))
    .map((r) => ({ advertiser_id: r.advertiser_id, store_id: r.store_id, campaign_id: String(r.campaign_id), campaign_name: r.campaign_name, tt_account_name: r.tt_account_name }))
    .slice(0, 20);
}

/** Room pull right before a report is built: never longer than this; on timeout it sends what it has. */
const FRESH_BUDGET_MS = 20_000;

/* ── Gateway (base URL: waGateway() from lib/waGateway.ts) ─────────── */

/** The PeningBot instance a report sends from (null = not set / unreadable). */
export function cfgDevice(c: Pick<WaReportCfg, "device_enc">): string | null {
  if (!c.device_enc) return null;
  try {
    return decryptToken(c.device_enc);
  } catch {
    return null;
  }
}

/** Gateway status of a device (read-only): connected or not, and its WhatsApp number. */
export async function deviceStatus(device: string): Promise<{ ok: boolean; known: boolean; status?: string; number?: string; name?: string; error?: string }> {
  try {
    const q = new URLSearchParams({ device_id: device });
    const res = await fetch(`${await waGateway()}/api/statusDevice?${q}`, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
    const j = (await res.json().catch(() => null)) as any;
    // An id the gateway doesn't have falls through to the old WhaCenter API ("Invalid API Key",
    // "Account Already Expired") or 404s — either way it is not a PeningBot device.
    const msg = String(j?.message ?? `HTTP ${res.status}`).replaceAll(device, "****").slice(0, 160);
    if (res.status === 404 || /invalid api key|expired|unknown device/i.test(msg))
      return { ok: false, known: false, error: "Device ID tidak dikenali oleh PeningBot" };
    if (!j?.status) return { ok: false, known: true, error: msg };
    return {
      ok: true, known: true, status: String(j.data?.status ?? ""),
      number: j.data?.nomor ? String(j.data.nomor) : undefined, name: j.data?.nama ? String(j.data.nama) : undefined,
    };
  } catch {
    return { ok: false, known: true, error: "PeningBot tidak dapat dihubungi" };
  }
}

/** The WhatsApp groups an instance is in whose name contains `subject` (read-only; sends nothing). */
export async function findGroups(device: string, subject = ""): Promise<{ ok: boolean; groups: { jid: string; subject: string; member: boolean }[]; error?: string }> {
  try {
    const q = new URLSearchParams({ device_id: device, subject });
    const res = await fetch(`${await waGateway()}/api/groups?${q}`, { signal: AbortSignal.timeout(20_000), cache: "no-store" });
    const j = (await res.json().catch(() => null)) as any;
    if (!j?.status) return { ok: false, groups: [], error: String(j?.message ?? `HTTP ${res.status}`).replaceAll(device, "****").slice(0, 160) };
    const list = Array.isArray(j.data) ? j.data : Array.isArray(j.data?.groups) ? j.data.groups : [];
    return {
      ok: true,
      groups: list
        .map((g: any) => ({ jid: String(g.jid ?? g.id ?? ""), subject: String(g.subject ?? g.name ?? ""), member: g.member !== false }))
        .filter((g: { jid: string }) => /^\d{6,30}@g\.us$/.test(g.jid)),
    };
  } catch {
    return { ok: false, groups: [], error: "PeningBot tidak dapat dihubungi" };
  }
}

export type SendResult = { ok: boolean; retryable: boolean; detail: string };

/** Post one text to one group JID. Never throws; never includes the device id in `detail`. */
export async function sendToGroup(device: string | null, jid: string, text: string): Promise<SendResult> {
  if (!device) return { ok: false, retryable: false, detail: "Device PeningBot belum ditetapkan" };
  try {
    const res = await fetch(`${await waGateway()}/api/send`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ device_id: device, number: jid, message: text }).toString(),
      signal: AbortSignal.timeout(50_000),
    });
    const j = (await res.json().catch(() => null)) as { status?: boolean; message?: string; data?: { id?: string } } | null;
    if (j?.status) return { ok: true, retryable: false, detail: `ok ${j.data?.id ?? ""}`.trim() };
    const msg = String(j?.message ?? `HTTP ${res.status}`).replaceAll(device, "****").slice(0, 200);
    return { ok: false, retryable: /not connected|is starting/i.test(msg), detail: msg };
  } catch (e: any) {
    // A timeout may still have been delivered — never retried (the gateway send is not idempotent).
    const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
    return { ok: false, retryable: false, detail: timeout ? "timeout (tidak diulang)" : "network error" };
  }
}

/* ── The schedule (owner-set LIVE windows, e.g. 08:00–10:00) ─────────── */

export type WaWindow = { start: string; end: string };
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const hmMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const DAY_MS = 86_400_000;
/**
 * A 30-min report still goes out this late (cron ticks missed — e.g. pg_cron "job startup
 * timeout" while the DB was overloaded on 17/12 lost 11:30 and 12:00). Just under one slot, so a
 * late report never overlaps the next one; any single successful tick in the 29 min sends it.
 */
const SLOT_GRACE_MS = SLOT_MS - 60_000;
/** A TAMAT missed at the window's end (cron down, a deploy) still goes out up to this late. */
const FINAL_CATCHUP_MS = 30 * 60_000;

/** Validated windows: "HH:MM", same day, ≥ 30 min, sorted, not overlapping, at most 12. */
export function cleanSchedule(raw: unknown): { ok: true; windows: WaWindow[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "Jadual tidak sah." };
  if (raw.length > 12) return { ok: false, error: "Maksimum 12 slot jadual." };
  const w = raw.map((x: any) => ({ start: String(x?.start ?? "").trim(), end: String(x?.end ?? "").trim() }));
  for (const x of w) {
    if (!HM_RE.test(x.start) || !HM_RE.test(x.end)) return { ok: false, error: "Masa jadual tidak sah (contoh 08:00)." };
    if (hmMin(x.end) - hmMin(x.start) < 30)
      return { ok: false, error: `Jadual ${x.start}–${x.end}: masa tamat mesti sekurang-kurangnya 30 minit selepas mula (dalam hari yang sama).` };
  }
  w.sort((a, b) => hmMin(a.start) - hmMin(b.start));
  for (let i = 1; i < w.length; i++)
    if (hmMin(w[i].start) < hmMin(w[i - 1].end)) return { ok: false, error: `Jadual bertindih: ${w[i - 1].start}–${w[i - 1].end} dan ${w[i].start}–${w[i].end}.` };
  return { ok: true, windows: w };
}

/**
 * A report of this brand (preview or send) is due within `mins` minutes, or one was due in the last
 * 2 minutes. lib/livePull keeps the brand's LIVE ads pull at its 2-minute cadence then, so the report
 * reads fresh rooms (the report also pulls its own rooms just before sending).
 */
export async function waSlotSoon(bid: number, mins = 10): Promise<boolean> {
  // "Semua LIVE" brands have no report times to prepare for (runAll reads what the pull already has).
  const rows = await db
    .prepare("SELECT schedule FROM wa_live_reports WHERE brand_user_id = ? AND mode <> 'off' AND kind = 'list'")
    .all<{ schedule: unknown }>(bid);
  const now = nowWall();
  const near = (t: number) => t >= now - 2 * 60_000 && t - now <= mins * 60_000;
  for (const r of rows) {
    const c = cleanSchedule(typeof r.schedule === "string" ? JSON.parse(r.schedule) : r.schedule);
    if (!c.ok) continue;
    for (const { s, e } of windowsAround(now, c.windows)) {
      for (let t = s + SLOT_MS; t < e; t += SLOT_MS) if (near(t)) return true;
      if (near(e)) return true;
    }
  }
  return false;
}

/** The windows of yesterday, today and tomorrow as wall-clock ms. */
function windowsAround(now: number, sched: WaWindow[]) {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const out: { s: number; e: number }[] = [];
  for (const day of [today - DAY_MS, today, today + DAY_MS])
    for (const w of sched) out.push({ s: day + hmMin(w.start) * 60_000, e: day + hmMin(w.end) * 60_000 });
  return out;
}

/** Report times of a window: every 30 min after its start, then TAMAT at its end. */
export function windowSlots(w: WaWindow): { at: string; final: boolean }[] {
  const s = hmMin(w.start), e = hmMin(w.end), out: { at: string; final: boolean }[] = [];
  const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  for (let t = s + 30; t < e; t += 30) out.push({ at: hm(t), final: false });
  out.push({ at: hm(e), final: true });
  return out;
}

/** The next scheduled report time after now (the card's "Report seterusnya"). */
export function nextSlot(sched: WaWindow[], now = nowWall()): { at: string; final: boolean } | null {
  let best: { ms: number; final: boolean } | null = null;
  for (const { s, e } of windowsAround(now, sched)) {
    for (let t = s + SLOT_MS; t < e; t += SLOT_MS) if (t > now && (!best || t < best.ms)) best = { ms: t, final: false };
    if (e > now && (!best || e < best.ms)) best = { ms: e, final: true };
  }
  return best ? { at: wallStr(best.ms).slice(0, 16), final: best.final } : null;
}

export type Decision = { kind: "none" } | { kind: "due"; slotMs: number; final: boolean; items: Item[] };

/**
 * What to send now (pure; the cron calls it every 2 minutes).
 *   - Inside a window, every 30 min (start + 30, + 60, … before its end): the listed accounts on
 *     air, plus those that ended since the previous report. Nobody LIVE → nothing is sent.
 *   - At the window's end, on time: "REPORT TAMAT LIVE <end>" with every listed LIVE of the window;
 *     one still on air goes in with its numbers so far, and no follow-up is sent after it (owner
 *     22-12-2026: keep it as is). A TAMAT missed at the end time (cron down, a deploy) still goes out
 *     up to FINAL_CATCHUP_MS late.
 * lastSlot = the last report time already claimed (never sent twice).
 */
export function decide(sched: WaWindow[], lastSlot: number | null, items: Item[], now: number): Decision {
  const fresh = (ms: number) => lastSlot == null || ms > lastSlot;
  for (const { s, e } of windowsAround(now, sched)) {
    if (s > now) continue;
    for (let t = s + SLOT_MS; t < e && t <= now; t += SLOT_MS) {
      if (now - t > SLOT_GRACE_MS || !fresh(t)) continue;
      const show = items.filter((i) => i.onAir || (!!i.end && wallMs(i.end) > Math.max(t - SLOT_MS, s)));
      if (show.length) return { kind: "due", slotMs: t, final: false, items: show };
    }
    if (e <= now && now - e <= FINAL_CATCHUP_MS && fresh(e)) {
      // Sent at the end time itself; a LIVE still on air is included with its numbers so far.
      const win = items.filter((i) => wallMs(i.start) < e && (i.onAir || (!!i.end && wallMs(i.end) > s)));
      if (win.length) return { kind: "due", slotMs: e, final: true, items: win };
    }
  }
  return { kind: "none" };
}

/** Within a window, or shortly after one ended (its TAMAT may still be due). */
function scheduleActive(sched: WaWindow[], now: number) {
  return windowsAround(now, sched).some(({ s, e }) => now >= s && now <= e + FINAL_CATCHUP_MS);
}

/* ── The scheduler (cron, every 2 minutes) ───────────────────────── */

async function logSend(cfg: WaReportCfg, slot: string, jid: string | null, attempt: number, lives: number, r: SendResult, body: string, mode: string, age: unknown = null) {
  await db
    .prepare(
      `INSERT INTO wa_live_report_log (report_id, slot, mode, lives, ok, detail, body, group_jid, attempt, retryable, data_age)
       VALUES (?, ?::timestamp, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb)`
    )
    .run(cfg.id, slot, mode, lives, r.ok, r.detail, body, jid, attempt, r.retryable, age == null ? null : JSON.stringify(age))
    .catch(() => null);
}

/** "KIYORA + GLUVERA" / "Kiyora" → ["KIYORA", "GLUVERA"]: the product names a group's product is matched on. */
export function productWords(label: string | null | undefined): string[] {
  return String(label ?? "")
    .normalize("NFKC")
    .toUpperCase()
    .split("+")
    .map((w) => w.replace(/[^\p{L}\p{N}]+/gu, " ").trim())
    .filter(Boolean);
}

/**
 * Who gets which LIVEs ("Semua LIVE"): a group with no product gets every LIVE; a group with a product
 * (e.g. KIYORA) the LIVEs whose "Produk" names it ("KIYORA + GLUVERA" goes to both). A LIVE that no
 * product group takes (product not learned yet, or one with no group) is never lost: it goes to the
 * groups with no product, or — when every group has a product — to every group. Groups that get the
 * same LIVEs share one message. No group has a product → one message to all (as before).
 */
export function routeItems(groups: WaGroup[], items: Item[]): { groups: WaGroup[]; items: Item[] }[] {
  const want = groups.map((g) => productWords(g.product)[0] ?? null);
  if (want.every((w) => !w)) return groups.length ? [{ groups, items }] : [];
  const tagged = new Set(want.filter((w): w is string => !!w));
  const catchAll = want.some((w) => !w);
  // The product groups each LIVE belongs to (empty = none takes it).
  const taken = items.map((i) => productWords(i.product).filter((w) => tagged.has(w)));
  const out = new Map<string, { groups: WaGroup[]; items: Item[] }>();
  groups.forEach((g, gi) => {
    const w = want[gi];
    const mine = w ? items.filter((_, k) => taken[k].includes(w) || (!taken[k].length && !catchAll)) : items;
    const sig = mine.map((i) => i.key).join("|");
    const cur = out.get(sig);
    if (cur) cur.groups.push(g);
    else out.set(sig, { groups: [g], items: mine });
  });
  return [...out.values()];
}

async function deliver(cfg: WaReportCfg, slot: string, text: string, lives: number, groups: WaGroup[], attempt: number, age: unknown = null) {
  if (cfg.mode !== "send") {
    await logSend(cfg, slot, null, attempt, lives, { ok: true, retryable: false, detail: "preview (tidak dihantar)" }, text, cfg.mode, age);
    return { ok: true, detail: "preview" };
  }
  // The groups are independent: post to them at the same time (HTTP only, no DB pool use).
  const device = cfgDevice(cfg);
  const results = await Promise.all(groups.map((g) => sendToGroup(device, g.jid, text).then((r) => ({ g, r }))));
  for (const { g, r } of results) await logSend(cfg, slot, g.jid, attempt, lives, r, text, cfg.mode, age);
  const bad = results.filter((x) => !x.r.ok);
  return { ok: !bad.length, detail: bad.length ? bad.map((x) => `${x.g.name}: ${x.r.detail}`).join("; ") : `${results.length} group` };
}

export type RunResult = { id: number; action: string; detail?: string };

/** The report (automatic + test) is only sent when BOTH TikTok Ads (GMV Max) and TikTok Shop
 *  (Seller Center) are connected: without GMV Max every Spend reads RM0 ("Spend X Jalan"), without
 *  Seller Center there is no LIVE / GMV to report. `b` = the SQL expression of the brand user id. */
const ADS_OK_SQL = (b: string) =>
  `EXISTS (SELECT 1 FROM tiktok_ads_connections a WHERE a.brand_user_id = ${b} AND (a.demo OR a.access_token_enc IS NOT NULL))`;
const SHOP_OK_SQL = (b: string) =>
  `EXISTS (SELECT 1 FROM tiktok_shop_connections s WHERE s.brand_user_id = ${b}
      AND (s.demo OR (s.access_token_enc IS NOT NULL AND s.revoked_at IS NULL AND s.reauth_reason IS NULL
                      AND (s.refresh_expires_at IS NULL OR s.refresh_expires_at > now())
                      AND EXISTS (SELECT 1 FROM tiktok_shop_shops sh WHERE sh.brand_user_id = s.brand_user_id AND sh.selected))))`;

export type ReportGate = {
  ok: boolean;
  /** null = connected; "paused" = Putuskan (data kept, at = when); "missing" = never connected / purged. */
  ads: null | "paused" | "missing";
  ads_at: string | null;
  /** null = connected; "missing" = not connected; "reauth" = needs Sambung semula; "no_shop" = no shop picked. */
  shop: null | "missing" | "reauth" | "no_shop";
};

/** Same rule as runLiveWaReports' WHERE, plus the reason for the Profile card. */
export async function reportGate(bid: number): Promise<ReportGate> {
  const r = await db
    .prepare(
      `SELECT ${ADS_OK_SQL("u.id")} AS ads_ok, ${SHOP_OK_SQL("u.id")} AS shop_ok,
              to_char(a.disconnected_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS ads_at,
              (s.brand_user_id IS NOT NULL) AS shop_row,
              (s.access_token_enc IS NOT NULL AND s.revoked_at IS NULL AND s.reauth_reason IS NULL
                 AND (s.refresh_expires_at IS NULL OR s.refresh_expires_at > now())) AS shop_tok
         FROM users u
         LEFT JOIN tiktok_ads_connections a ON a.brand_user_id = u.id
         LEFT JOIN tiktok_shop_connections s ON s.brand_user_id = u.id
        WHERE u.id = ?`
    )
    .get<{ ads_ok: boolean; shop_ok: boolean; ads_at: string | null; shop_row: boolean; shop_tok: boolean | null }>(bid);
  const ads = r?.ads_ok ? null : r?.ads_at ? "paused" : "missing";
  const shop = r?.shop_ok ? null : !r?.shop_row ? "missing" : r.shop_tok ? "no_shop" : "reauth";
  return { ok: !ads && !shop, ads, ads_at: ads === "paused" ? r?.ads_at ?? null : null, shop };
}

/** One line for an API error / log: what is still missing. */
export function gateText(g: ReportGate): string {
  const miss = [
    g.ads ? `TikTok Ads (GMV Max) ${g.ads === "paused" ? `diputuskan${g.ads_at ? ` pada ${g.ads_at}` : ""}` : "belum disambung"}` : "",
    g.shop ? `TikTok Shop (Seller Center) ${g.shop === "reauth" ? "perlu sambung semula" : g.shop === "no_shop" ? "belum pilih kedai" : "belum disambung"}` : "",
  ].filter(Boolean);
  return `Report hanya dihantar bila TikTok Ads (GMV Max) dan TikTok Shop (Seller Center) kedua-duanya bersambung. Sekarang: ${miss.join("; ")}. Sambung di tab Sambungan.`;
}

export async function runLiveWaReports(): Promise<RunResult[]> {
  const cfgs = await db
    .prepare(
      `SELECT id, brand_user_id, name, accounts, groups, mode, schedule, product, kind, ${DEVICE_SQL("r")} AS device_enc,
              to_char(last_slot, 'YYYY-MM-DD HH24:MI:SS') AS last_slot
         FROM wa_live_reports r
        WHERE r.mode <> 'off'
          -- Sent only while BOTH TikTok Ads (GMV Max) and TikTok Shop (Seller Center) are connected
          -- (reportGate). A "Putuskan" pauses it; "Sambung semula" resumes it on schedule.
          AND ${ADS_OK_SQL("r.brand_user_id")}
          AND ${SHOP_OK_SQL("r.brand_user_id")}
        ORDER BY r.id`
    )
    .all<WaReportCfg>();
  const out: RunResult[] = [];
  // The cron route has 60 s: a report time is only claimed with enough left to build and send it.
  const deadline = Date.now() + 50_000;
  for (const cfg of cfgs) {
    try {
      out.push(await runOne(deadline, {
        ...cfg, groups: Array.isArray(cfg.groups) ? cfg.groups : [], schedule: Array.isArray(cfg.schedule) ? cfg.schedule : [],
        kind: cfg.kind === "all" ? "all" : "list",
      }));
      // A check that failed earlier is cleared once one goes through (no write when there was none).
      await db.prepare("UPDATE wa_live_reports SET check_error = NULL WHERE id = ? AND check_error IS NOT NULL").run(cfg.id).catch(() => null);
    } catch (e: any) {
      const detail = String(e?.message || e).slice(0, 200);
      // Never silent: kept on the config (the next minute retries; the slot stays due for 29 min).
      await db.prepare("UPDATE wa_live_reports SET check_error = ?, check_error_at = now() WHERE id = ?").run(detail, cfg.id).catch(() => null);
      out.push({ id: cfg.id, action: "error", detail });
    }
  }
  return out;
}

/**
 * Watchdog (lib/watchdog.ts), read-only: automatic reports whose report time is due now but not claimed yet
 * (decide() says "due"), with how late it is. Never claims or sends — the minute cron, or the watchdog
 * re-running that cron, does (the last_slot claim keeps it to one send).
 */
export async function waPending(): Promise<{ id: number; bid: number; slot: string; late_s: number; final: boolean }[]> {
  const cfgs = await db
    .prepare(
      `SELECT id, brand_user_id, name, accounts, groups, mode, schedule, product, kind, ${DEVICE_SQL("r")} AS device_enc,
              to_char(last_slot, 'YYYY-MM-DD HH24:MI:SS') AS last_slot
         FROM wa_live_reports r
        WHERE r.mode = 'send' AND r.kind = 'list' AND ${ADS_OK_SQL("r.brand_user_id")} AND ${SHOP_OK_SQL("r.brand_user_id")}
        ORDER BY r.id`
    )
    .all<WaReportCfg>();
  const out: { id: number; bid: number; slot: string; late_s: number; final: boolean }[] = [];
  const now = nowWall();
  for (const c of cfgs) {
    const schedule = Array.isArray(c.schedule) ? c.schedule : [];
    if (!scheduleActive(schedule, now)) continue;
    const last = c.last_slot ? wallMs(c.last_slot) : null;
    const d = decide(schedule, last, await liveItems(c), now);
    if (d.kind === "due") out.push({ id: c.id, bid: Number(c.brand_user_id), slot: wallStr(d.slotMs), late_s: Math.round((now - d.slotMs) / 1000), final: d.final });
  }
  return out;
}

async function runOne(deadline: number, cfg: WaReportCfg): Promise<RunResult> {
  const now = nowWall();
  const last = cfg.last_slot ? wallMs(cfg.last_slot) : null;
  const done = (ok: boolean, detail: string) =>
    db.prepare("UPDATE wa_live_reports SET last_at = now(), last_ok = ?, last_error = ? WHERE id = ?").run(ok, ok ? null : detail, cfg.id);

  // Retry a retryable group failure of the last report (once, same text, within 10 min). A report
  // time can carry more than one message ("Semua LIVE": the 30-min reports and a TAMAT): per message.
  if (cfg.mode === "send" && last != null && now - last < RETRY_WINDOW_MS + FINAL_CATCHUP_MS) {
    const rows = await db
      .prepare(
        `SELECT DISTINCT ON (group_jid, md5(body)) group_jid, ok, retryable, attempt, lives, body,
                EXTRACT(EPOCH FROM now() - created_at)::int AS age
           FROM wa_live_report_log WHERE report_id = ? AND slot = ?::timestamp AND group_jid IS NOT NULL AND mode = 'send'
          ORDER BY group_jid, md5(body), created_at DESC`
      )
      .all<{ group_jid: string; ok: boolean; retryable: boolean; attempt: number; lives: number; body: string; age: number }>(cfg.id, cfg.last_slot);
    const redo = rows.filter((x) => !x.ok && x.retryable && x.attempt < MAX_ATTEMPTS && x.age >= 25 && x.age < RETRY_WINDOW_MS / 1000);
    if (redo.some((x) => cfg.groups.some((g) => g.jid === x.group_jid))) {
      // Two triggers run every minute (pg_cron + Vercel Cron): only one of them may retry.
      const mine = await db
        .prepare(
          `UPDATE wa_live_reports SET retry_claim_at = now()
            WHERE id = ? AND (retry_claim_at IS NULL OR retry_claim_at < now() - interval '90 seconds') RETURNING id`
        )
        .get(cfg.id);
      if (!mine) return { id: cfg.id, action: "retry-claimed-elsewhere" };
      let ok = true;
      const detail: string[] = [];
      for (const body of [...new Set(redo.map((x) => x.body))]) {
        const mineRows = redo.filter((x) => x.body === body);
        const groups = cfg.groups.filter((g) => mineRows.some((x) => x.group_jid === g.jid));
        if (!groups.length) continue;
        const r = await deliver(cfg, cfg.last_slot!, body, mineRows[0].lives, groups, 2);
        ok &&= r.ok;
        detail.push(r.detail);
      }
      await done(ok, detail.join("; "));
      return { id: cfg.id, action: "retry", detail: detail.join("; ") };
    }
  }

  if (cfg.kind === "all") return runAll(deadline, cfg, done);
  if (!scheduleActive(cfg.schedule, now)) return { id: cfg.id, action: "outside-schedule" };
  const items = await liveItems(cfg);
  const d = decide(cfg.schedule, last, items, now);
  if (d.kind === "none") return { id: cfg.id, action: "wait" };
  // Too little time left in this call (several brands due at once / a slow DB): the next minute's
  // tick takes it — never claim a report time that might not be sent.
  if (Date.now() > deadline - 25_000) return { id: cfg.id, action: "deferred" };

  // Claim the report time (one sender even if two cron runs overlap), then build and send.
  const slot = wallStr(d.slotMs);
  const claim = await db
    .prepare(
      `UPDATE wa_live_reports SET last_slot = ?::timestamp, updated_at = now()
        WHERE id = ? AND last_slot IS NOT DISTINCT FROM ?::timestamp RETURNING id`
    )
    .get(slot, cfg.id, cfg.last_slot);
  if (!claim) return { id: cfg.id, action: "claimed-elsewhere" };

  // Fresh GMV Max rooms for the on-air accounts (one targeted pull per report time, hard budget):
  // the regular pass can leave a room ~15 min old, and a stale room read Spend high / ROAS 0.
  const t0 = Date.now();
  let pull: { pulled: number; targets: number; errors: string[]; timeout?: boolean } = { pulled: 0, targets: 0, errors: [] };
  let show = d.items;
  try {
    const targets = await reportTargets(cfg.brand_user_id, d.items);
    pull.targets = targets.length;
    // Leave ~15 s of the call for the re-read and the send.
    const budget = Math.min(FRESH_BUDGET_MS, deadline - Date.now() - 15_000);
    if (targets.length && budget >= 5_000) {
      const res = await Promise.race([
        freshenLiveRooms(cfg.brand_user_id, targets, budget - 2_000),
        new Promise<null>((ok) => setTimeout(() => ok(null), budget)),
      ]);
      pull = res ? { ...pull, ...res } : { ...pull, timeout: true };
      // Rebuild with the fresh rooms; same report time, same rule. Too slow / failed: the first read goes.
      const fresh = await Promise.race([
        liveItems(cfg),
        new Promise<null>((ok) => setTimeout(() => ok(null), Math.max(3_000, deadline - Date.now() - 8_000))),
      ]);
      const again = fresh ? decide(cfg.schedule, last, fresh, now) : null;
      if (again?.kind === "due" && again.slotMs === d.slotMs) show = again.items;
      else pull.errors.push(fresh ? "rebuild: slot changed" : "rebuild: timeout");
    } else if (targets.length) {
      pull.errors.push("skipped: no time left");
    }
  } catch (e: any) {
    pull.errors.push(String(e?.message || e).slice(0, 140));
  }
  const blocks = byAccount(show);
  const age = {
    pull: { ...pull, errors: pull.errors.slice(0, 3), ms: Date.now() - t0 },
    blocks: blocks.map((b) => ({ acc: b.acc, age_s: b.age == null ? null : Math.round(b.age), spend: +b.spend.toFixed(2), gross: +b.gross.toFixed(2), gmv: +b.gmv.toFixed(2) })),
  };
  const n = blocks.length;
  const r = await deliver(cfg, slot, reportText(d.slotMs, show, d.final), n, cfg.groups, 1, age);
  await done(r.ok, r.detail);
  return { id: cfg.id, action: `${cfg.mode === "send" ? "sent" : "preview"}${d.final ? "-final" : ""}`, detail: `${slot.slice(11, 16)} · ${n} akaun · ${r.detail}` };
}

/* ── "Semua LIVE" (kind "all"): each LIVE's own report times ─────────── */

/** A LIVE's report times: every 30 min after its start up to 3 h (owner 27-12-2026); after that only its TAMAT. */
const ALL_STEP_MS = 30 * 60_000;
const ALL_STEPS = 6;
/** Each brand is looked at once per 10 minutes; report times inside the same 10 minutes share a message. */
const ALL_TICK_MS = 10 * 60_000;
/** A report time missed by more than this (cron down, report just switched on) is skipped, never sent late in a burst. */
const ALL_LATE_MS = 15 * 60_000;
/** TAMAT still goes out up to this long after the LIVE ended (else it is closed quietly). */
const ALL_END_MS = 30 * 60_000;

/** "30 MINIT", "1 JAM", "1 JAM 30 MINIT" … "3 JAM": report time k (1–6) of a LIVE. */
export function stepLabel(k: number): string {
  const m = k * 30, h = Math.floor(m / 60), r = m % 60;
  return [h ? `${h} JAM` : "", r ? `${r} MINIT` : ""].filter(Boolean).join(" ");
}

/** The brand's latest 10-minute mark (wall ms), offset by its id so brands don't all build in the same minute. */
export function allTick(now: number, bid: number): number {
  const off = (bid % 10) * 60_000;
  return Math.floor((now - off) / ALL_TICK_MS) * ALL_TICK_MS + off;
}

export type AllJob = { live_id: string; acc: string; start: string; step: number; ended: string | null };
export type AllPlan = {
  /** live → report time k to send now. */
  steps: Map<string, number>;
  /** lives to send TAMAT for (ended; their remaining report times are cancelled). */
  ends: Set<string>;
  /** live → report time k passed too long ago: moved on without sending. */
  skip: Map<string, number>;
  /** lives closed without a message (ended long ago, or never ended in the shop list after 12 h). */
  close: Set<string>;
};

/** What each open LIVE is due for at wall time `now` (pure). */
export function planAll(jobs: AllJob[], now: number): AllPlan {
  const p: AllPlan = { steps: new Map(), ends: new Set(), skip: new Map(), close: new Set() };
  for (const j of jobs) {
    const s = wallMs(j.start);
    if (j.ended) {
      (now - wallMs(j.ended) <= ALL_END_MS ? p.ends : p.close).add(j.live_id);
      continue;
    }
    if (now - s > 12 * 3600_000) { p.close.add(j.live_id); continue; }
    const k = Math.min(ALL_STEPS, Math.floor((now - s) / ALL_STEP_MS));
    if (k <= j.step) continue;
    if (now - (s + k * ALL_STEP_MS) <= ALL_LATE_MS) p.steps.set(j.live_id, k);
    else p.skip.set(j.live_id, k);
  }
  return p;
}

/**
 * The shop's LIVEs with no job yet get one (step 0 = nothing sent): on air (started in the last 12 h —
 * also the ones already running when the report is switched on: their passed report times are skipped,
 * their TAMAT still comes), or ended in the last 30 min (a short LIVE between two passes: its TAMAT).
 */
async function registerLives(cfg: WaReportCfg) {
  await db
    .prepare(
      `INSERT INTO wa_live_jobs (report_id, live_id, acc, started_at)
       SELECT DISTINCT ON (l.live_id) ?, l.live_id,
              COALESCE(NULLIF(lower(btrim(l.creator_username)), ''), NULLIF(lower(btrim(l.creator_nickname)), ''), '-'),
              l.started_at
         FROM tiktok_shop_lives l
        WHERE l.brand_user_id = ? AND NOT l.demo
          AND l.stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1
          AND l.started_at > (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '12 hours'
          AND (l.ended_at IS NULL OR l.ended_at > (now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '30 minutes')
          AND NOT EXISTS (SELECT 1 FROM wa_live_jobs j WHERE j.report_id = ? AND j.live_id = l.live_id)
        ORDER BY l.live_id, l.started_at
       ON CONFLICT DO NOTHING`
    )
    .run(cfg.id, cfg.brand_user_id, cfg.id);
}

/** Open jobs with their LIVE's end as the shop list has it now. */
async function openJobs(cfg: Pick<WaReportCfg, "id" | "brand_user_id">): Promise<AllJob[]> {
  const rows = await db
    .prepare(
      `SELECT j.live_id, j.acc, to_char(j.started_at, 'YYYY-MM-DD HH24:MI:SS') AS start, j.step,
              (SELECT to_char(MAX(l.ended_at), 'YYYY-MM-DD HH24:MI:SS') FROM tiktok_shop_lives l
                WHERE l.brand_user_id = ? AND NOT l.demo AND l.live_id = j.live_id
                  AND l.stat_date BETWEEN j.started_at::date - 1 AND j.started_at::date + 1) AS ended
         FROM wa_live_jobs j
        WHERE j.report_id = ? AND NOT j.done`
    )
    .all<AllJob>(cfg.brand_user_id, cfg.id);
  return rows.map((r) => ({ ...r, step: Number(r.step) }));
}

/** For the Profile card: LIVEs being followed now, and the next report time (wall "YYYY-MM-DD HH:MM"). */
export async function allWatch(cfg: Pick<WaReportCfg, "id" | "brand_user_id">): Promise<{ open: number; next: string | null }> {
  const jobs = (await openJobs(cfg)).filter((j) => !j.ended);
  const now = nowWall();
  let best: number | null = null;
  for (const j of jobs) {
    if (j.step >= ALL_STEPS) continue;
    const due = Math.max(wallMs(j.start) + (j.step + 1) * ALL_STEP_MS, now);
    // Sent at the brand's first 10-minute mark at or after the report time.
    let t = allTick(due, cfg.brand_user_id);
    if (t < due) t += ALL_TICK_MS;
    if (best == null || t < best) best = t;
  }
  return { open: jobs.length, next: best == null ? null : wallStr(best).slice(0, 16) };
}

type JobUpd = { id: string; step: number; done: boolean };

/** Set each LIVE's progress (step -1 = keep). Text arrays only: postgres.js sends a JS boolean / number
 *  array as a scalar ("cannot cast type boolean to boolean[]", 27-12-2026), so step and done travel as
 *  text and are cast in SQL. */
async function setJobs(reportId: number, upd: JobUpd[]) {
  if (!upd.length) return;
  await db
    .prepare(
      `UPDATE wa_live_jobs j
          SET step = CASE WHEN x.step < 0 THEN j.step ELSE x.step END, done = x.done, updated_at = now()
         FROM (SELECT unnest(?::text[]) AS live_id, unnest(?::text[])::int AS step, unnest(?::text[])::boolean AS done) x
        WHERE j.report_id = ? AND j.live_id = x.live_id`
    )
    .run(upd.map((u) => u.id), upd.map((u) => String(u.step)), upd.map((u) => (u.done ? "true" : "false")), reportId);
}

/**
 * One 10-minute pass of a "Semua LIVE" brand: claim the mark, register new LIVEs, send what is due
 * (one message for the 30-min reports, one for the TAMATs), then move each LIVE on. A LIVE that
 * ended (early or not) gets TAMAT and its remaining report times are dropped. Cheap when nothing is
 * due: three small queries, no LIVE data is built, no TikTok call.
 */
async function runAll(deadline: number, cfg: WaReportCfg, done: (ok: boolean, detail: string) => Promise<unknown>): Promise<RunResult> {
  const now = nowWall();
  const tick = allTick(now, cfg.brand_user_id);
  if (cfg.last_slot && wallMs(cfg.last_slot) >= tick) return { id: cfg.id, action: "wait" };
  if (Date.now() > deadline - 25_000) return { id: cfg.id, action: "deferred" };
  const slot = wallStr(tick);
  // One runner per mark even when pg_cron and Vercel Cron overlap.
  const claim = await db
    .prepare("UPDATE wa_live_reports SET last_slot = ?::timestamp WHERE id = ? AND last_slot IS NOT DISTINCT FROM ?::timestamp RETURNING id")
    .get(slot, cfg.id, cfg.last_slot);
  if (!claim) return { id: cfg.id, action: "claimed-elsewhere" };

  const bid = cfg.brand_user_id;
  await registerLives(cfg);
  const jobs = await openJobs(cfg);
  const plan = planAll(jobs, now);
  const details: string[] = [];
  let ok = true, sent = 0;

  // Move every LIVE on FIRST (to send, skipped, closed), then send: a message is sent at most once —
  // a failure after this point loses that message (it is logged), it never repeats on the next mark.
  const upd: JobUpd[] = [];
  for (const [id, k] of plan.skip) upd.push({ id, step: k, done: false });
  for (const [id, k] of plan.steps) upd.push({ id, step: k, done: false });
  for (const id of plan.close) upd.push({ id, step: -1, done: true });
  for (const id of plan.ends) upd.push({ id, step: -1, done: true });
  await setJobs(cfg.id, upd);
  const before = new Map(jobs.map((j) => [j.live_id, j.step]));

  if (plan.steps.size || plan.ends.size) {
    const pick = (items: Item[], ids: { has(id: string): boolean }) => items.filter((i) => i.key.startsWith("s") && ids.has(i.key.slice(1)));
    let items = await liveItems({ ...cfg, kind: "all" });
    // Fresh GMV Max rooms for the on-air LIVEs that have ads (none → no TikTok call), hard budget.
    const t0 = Date.now();
    let pull: { pulled: number; targets: number; errors: string[]; timeout?: boolean } = { pulled: 0, targets: 0, errors: [] };
    try {
      const targets = await reportTargets(bid, pick(items, plan.steps));
      pull.targets = targets.length;
      const budget = Math.min(FRESH_BUDGET_MS, deadline - Date.now() - 15_000);
      if (targets.length && budget >= 5_000) {
        const res = await Promise.race([
          freshenLiveRooms(bid, targets, budget - 2_000),
          new Promise<null>((r) => setTimeout(() => r(null), budget)),
        ]);
        pull = res ? { ...pull, ...res } : { ...pull, timeout: true };
        const fresh = await Promise.race([
          liveItems({ ...cfg, kind: "all" }),
          new Promise<null>((r) => setTimeout(() => r(null), Math.max(3_000, deadline - Date.now() - 8_000))),
        ]);
        if (fresh) items = fresh;
        else pull.errors.push("rebuild: timeout");
      }
    } catch (e: any) {
      pull.errors.push(String(e?.message || e).slice(0, 140));
    }
    const stepItems = pick(items, plan.steps);
    const endItems = pick(items, plan.ends);
    const msgs = [
      { ids: [...plan.steps.keys()], items: stepItems, final: false, short: "UPDATE LIVE" },
      { ids: [...plan.ends], items: endItems, final: true, short: "LIVE TAMAT" },
    ];
    for (const m of msgs) {
      const blocks = byAccount(m.items).filter((i) => !notLive(i));
      if (!blocks.length) continue; // a blip / not in the shop list: nothing to say (already moved on)
      if (Date.now() > deadline - 12_000) {
        // No time left in this call: put these LIVEs back as they were, the next mark sends them.
        await setJobs(cfg.id, m.ids.map((id) => ({ id, step: before.get(id) ?? 0, done: false })));
        details.push(`${m.final ? "TAMAT" : "report"} ditangguh`);
        continue;
      }
      // Each group its LIVEs (a product group only its product's); groups that get the same share one message.
      for (const part of routeItems(cfg.groups, m.items)) {
        const mine = byAccount(part.items).filter((i) => !notLive(i));
        if (!mine.length) continue;
        const age = {
          kind: "all", final: m.final,
          pull: { ...pull, errors: pull.errors.slice(0, 3), ms: Date.now() - t0 },
          blocks: mine.map((b) => ({ acc: b.acc, age_s: b.age == null ? null : Math.round(b.age), spend: +b.spend.toFixed(2), gross: +b.gross.toFixed(2), gmv: +b.gmv.toFixed(2) })),
        };
        const r = await deliver(cfg, slot, reportText(tick, part.items, m.final, m.short, true), mine.length, part.groups, 1, age);
        ok &&= r.ok;
        sent++;
        details.push(`${m.final ? "TAMAT" : "report"} ${mine.length} akaun · ${r.detail}`);
      }
    }
  }

  // Closed LIVEs are kept 2 days (the card / a check), then dropped.
  await db.prepare("DELETE FROM wa_live_jobs WHERE report_id = ? AND done AND updated_at < now() - interval '2 days'").run(cfg.id).catch(() => null);
  if (sent) await done(ok, details.join("; "));
  const open = jobs.length - plan.close.size - plan.ends.size;
  return {
    id: cfg.id,
    action: sent ? (cfg.mode === "send" ? "sent-all" : "preview-all") : "tick",
    detail: `${slot.slice(11, 16)} · ${open} LIVE dipantau${details.length ? ` · ${details.join(" | ")}` : ""}`,
  };
}

/** The LIVEs a preview / test shows now: on air (and just ended), else today's (none yet → yesterday's). */
async function previewShow(cfg: DataCfg) {
  const items = await liveItems(cfg);
  const onAir = items.filter((i) => i.onAir);
  const now = nowWall();
  const slotMs = Math.floor(now / 60_000) * 60_000;
  // Nobody on air: show today's listed LIVEs (none yet → yesterday's) so the format can be checked.
  const today = wallStr(now).slice(0, 10), yest = wallStr(now - DAY_MS).slice(0, 10);
  const day = items.some((i) => i.start.startsWith(today)) ? today : yest;
  const show = onAir.length ? items.filter((i) => i.onAir || (i.end && wallMs(i.end) > now - SLOT_MS)) : items.filter((i) => i.start.startsWith(day));
  return { show, onAir, slotMs };
}

/** The report as it would be right now (preview / manual test post). */
export async function previewNow(cfg: DataCfg): Promise<{ text: string; lives: number; onAir: number; slot: string }> {
  const { show, onAir, slotMs } = await previewShow(cfg);
  return { text: reportText(slotMs, show, false, undefined, cfg.kind === "all"), lives: byAccount(show).length, onAir: byAccount(onAir).length, slot: wallStr(slotMs) };
}

/** The test post, per group: in "Semua LIVE" a product group gets only its product's LIVEs (as the automatic report). */
export async function previewParts(cfg: DataCfg, groups: WaGroup[]): Promise<{ slot: string; parts: { groups: WaGroup[]; text: string; lives: number }[] }> {
  const { show, slotMs } = await previewShow(cfg);
  const routes = cfg.kind === "all" ? routeItems(groups, show) : [{ groups, items: show }];
  return {
    slot: wallStr(slotMs),
    parts: routes.map((p) => ({ groups: p.groups, text: reportText(slotMs, p.items, false, undefined, cfg.kind === "all"), lives: byAccount(p.items).length })),
  };
}

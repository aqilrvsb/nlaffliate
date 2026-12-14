import db from "@/lib/db";
import { brandCatalogue } from "@/lib/brand";
import { joinedLives } from "@/lib/brandAgg";
import { accKey } from "@/lib/affiliateLabels";
import { getSetting } from "@/lib/settings";
import { decryptToken } from "@/lib/tiktokAds";

/**
 * "Report LIVE" to WhatsApp groups through the PeningBot gateway (its admin device).
 *
 * One config (wa_live_reports) = one brand + a fixed list of TikTok @accounts + the group JIDs.
 * While any listed account is LIVE, a report goes to every group every 30 minutes:
 *   - Schedule follows the MAJORITY: the anchor is the median start time of the listed LIVEs on
 *     air (rounded to 5 min); reports are due at anchor + 30, + 60, … An account that starts
 *     later joins the next report anyway (its numbers are whatever it has so far). If a new
 *     majority starts off that grid, the schedule re-anchors to it. When nobody listed is on
 *     air, the session ends: if final_report is on and at least one report went out, a last
 *     "REPORT TAMAT LIVE" with every LIVE of the session (final numbers) is sent a few minutes
 *     after the last one ended (the shop figures settle first).
 *   - Each report lists the listed LIVEs on air at that slot, plus any that ended since the
 *     previous slot (their final numbers, once). Numbers are per LIVE, from its start.
 *   - Same figures as Report LIVE / LIVE Sekarang: View = GMV Max LIVE views when the LIVE has an
 *     ad match, else Seller Center views; Spend / ROAS = matched GMV Max (ROAS = Gross ÷ Spend);
 *     GMV = Seller Center Total Sales (while on air: the higher of it and GMV Max Gross, since
 *     the shop figure lags).
 * mode: off | preview (built + logged, nothing sent) | send.
 * Gateway rules (PeningBot): POST /api/send device_id + number (group JID) + message; status:false
 * = failure; retry only "device not connected" / "device is starting", never a timeout (a send
 * is not idempotent). The device id is the credential, server-side only, never logged or
 * returned: each report has its own (device_enc, AES-GCM, set by the brand in Profile), or —
 * when admin allowed it (default_device) — the default PeningBot admin device (env
 * PENINGBOT_WA_DEVICE or the setting peningbot_wa_device).
 */

export const WA_GATEWAY_DEFAULT = "https://dev-muse-automaton-production.up.railway.app";
const SLOT_MS = 30 * 60_000;
/** A retryable group send is tried again on a later tick, up to this long after its slot. */
const RETRY_WINDOW_MS = 10 * 60_000;
const MAX_ATTEMPTS = 2;
/** The closing report waits this long after the last LIVE ended. */
const FINAL_DELAY_MS = 6 * 60_000;

export type WaGroup = { jid: string; name: string };
export type WaReportCfg = {
  id: number; brand_user_id: number; name: string; accounts: string[]; groups: WaGroup[];
  mode: "off" | "preview" | "send"; anchor: string | null; sent: number; final_report: boolean;
  /** "Produk" for every block; empty = the catalogue brand named in the campaign (as Report LIVE). */
  product: string | null;
  /** The brand's own PeningBot device id (encrypted); null = the default device if allowed. */
  device_enc: string | null;
  default_device: boolean;
};
type DataCfg = Pick<WaReportCfg, "brand_user_id" | "accounts" | "product">;
export type Item = {
  key: string; acc: string; start: string; end: string | null; onAir: boolean;
  views: number; spend: number; gross: number; gmv: number; product: string;
};

/* ── Time: Malaysia wall clock as "UTC" milliseconds ─────────────── */

const wallMs = (s: string) => Date.parse(`${s.replace(" ", "T").slice(0, 19)}Z`);
const nowWall = () => Date.now() + 8 * 3600_000;
const wallStr = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** "8:30 MALAM", "10 PAGI", "12:30 TENGAH HARI", "2 PETANG" — Malaysia time of a slot. */
export function slotLabel(ms: number): string {
  const d = new Date(ms);
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  const hm = (x: number) => (m ? `${x}:${String(m).padStart(2, "0")}` : `${x}`);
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
const spendFmt = (n: number) => (n > 0 ? `RM${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "RM0");
const viewsFmt = (n: number) => {
  const v = Math.round(n);
  if (v < 1000) return String(v);
  return `${(v / 1000).toFixed(2).replace(/\.?0+$/, "")}K`;
};
const roasFmt = (gross: number, spend: number) => (spend > 0 && gross > 0 ? (gross / spend).toFixed(2) : "0");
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
    a.onAir ||= i.onAir;
    if (a.product === "—") a.product = i.product;
  }
  return [...m.values()];
}

export function reportText(slotMs: number, items: Item[], final = false): string {
  const d = new Date(slotMs);
  const title = `REPORT ${final ? "TAMAT " : ""}LIVE ${slotLabel(slotMs)} (${d.getUTCDate()}/${d.getUTCMonth() + 1})`;
  const blocks = byAccount(items).map((i) =>
    [
      `Produk: ${i.product}`,
      `Acc : ${i.acc}`,
      `Views : ${viewsFmt(i.views)}`,
      `Spend: ${spendFmt(i.spend)}`,
      `GMV: ${money(i.gmv)}`,
      `ROAS: ${roasFmt(i.gross, i.spend)}`,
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

export async function liveItems(cfg: DataCfg): Promise<Item[]> {
  const want = new Set(cfg.accounts.map(accKey).filter(Boolean));
  if (!want.size) return [];
  const now = nowWall();
  const today = wallStr(now).slice(0, 10), yest = wallStr(now - 86_400_000).slice(0, 10);
  const fixed = (cfg.product || "").trim().toUpperCase();
  const catalogue = fixed ? [{ name: fixed }] : await brandCatalogue(cfg.brand_user_id);
  const lives = (await joinedLives(cfg.brand_user_id, yest, today))
    .filter((l) => want.has(accKey(l.creator_username)) || want.has(accKey(l.creator_nickname)));
  // GMV Max rooms on air (near real time; the shop list lags a few minutes and its GMV more).
  const rooms = await db
    .prepare(
      `SELECT room_id, tt_account_name, campaign_name, live_name,
              to_char(launched_at, 'YYYY-MM-DD HH24:MI:SS') AS start,
              live_views::float8 AS views, cost::float8 AS cost, gross_revenue::float8 AS gross
         FROM tiktok_live_rooms
        WHERE brand_user_id = ? AND NOT demo AND live_status = 'ONGOING'
          AND synced_at > now() - interval '45 minutes'`
    )
    .all<{ room_id: string; tt_account_name: string | null; campaign_name: string | null; live_name: string | null; start: string | null; views: number; cost: number; gross: number }>(cfg.brand_user_id);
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
      onAir, views, spend, gross, gmv: onAir ? Math.max(l.gmv, gross) : l.gmv,
      product: productName(l.campaign_name ?? r?.campaign_name ?? r?.live_name, catalogue),
    });
  }
  // A room the shop list has not caught up with yet (first minutes of a LIVE).
  for (const r of rooms) {
    if (used.has(r.room_id) || !r.start) continue;
    const acc = alias.get(accKey(r.tt_account_name));
    if (!acc) continue;
    out.push({
      key: `r${r.room_id}`, acc, start: r.start, end: null, onAir: true,
      views: r.views, spend: r.cost, gross: r.gross, gmv: r.gross, product: productName(r.campaign_name || r.live_name, catalogue),
    });
  }
  return out.sort((a, b) => a.start.localeCompare(b.start) || a.acc.localeCompare(b.acc));
}

/** Median start of the LIVEs on air, rounded to 5 minutes — the majority's start. */
export function majorityStart(onAir: Item[]): number {
  const starts = onAir.map((i) => wallMs(i.start)).sort((a, b) => a - b);
  const mid = starts[Math.floor((starts.length - 1) / 2)];
  return Math.round(mid / (5 * 60_000)) * 5 * 60_000;
}

/* ── Gateway ─────────────────────────────────────────────────────── */

/** The default PeningBot admin device. */
export async function waDevice(): Promise<string | null> {
  const v = (process.env.PENINGBOT_WA_DEVICE || (await getSetting("peningbot_wa_device")) || "").trim();
  return v || null;
}
export async function waGateway(): Promise<string> {
  return ((await getSetting("peningbot_wa_url")) || process.env.PENINGBOT_WA_URL || WA_GATEWAY_DEFAULT).replace(/\/+$/, "");
}

/** The device a report sends from: its own, else the default one when allowed. */
export async function cfgDevice(c: Pick<WaReportCfg, "device_enc" | "default_device">): Promise<{ device: string | null; source: "own" | "default" | "none" }> {
  if (c.device_enc) {
    try {
      return { device: decryptToken(c.device_enc), source: "own" };
    } catch {
      return { device: null, source: "none" };
    }
  }
  const d = c.default_device ? await waDevice() : null;
  return d ? { device: d, source: "default" } : { device: null, source: "none" };
}

/** Gateway status of a device (read-only): connected or not, and its WhatsApp number. */
export async function deviceStatus(device: string): Promise<{ ok: boolean; known: boolean; status?: string; number?: string; error?: string }> {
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
    return { ok: true, known: true, status: String(j.data?.status ?? ""), number: j.data?.nomor ? String(j.data.nomor) : undefined };
  } catch {
    return { ok: false, known: true, error: "PeningBot tidak dapat dihubungi" };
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

/* ── The scheduler (cron, every 2 minutes) ───────────────────────── */

async function logSend(cfg: WaReportCfg, slot: string, jid: string | null, attempt: number, lives: number, r: SendResult, body: string, mode: string) {
  await db
    .prepare(
      `INSERT INTO wa_live_report_log (report_id, slot, mode, lives, ok, detail, body, group_jid, attempt, retryable)
       VALUES (?, ?::timestamp, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(cfg.id, slot, mode, lives, r.ok, r.detail, body, jid, attempt, r.retryable)
    .catch(() => null);
}

async function deliver(cfg: WaReportCfg, slot: string, text: string, lives: number, groups: WaGroup[], attempt: number) {
  if (cfg.mode !== "send") {
    await logSend(cfg, slot, null, attempt, lives, { ok: true, retryable: false, detail: "preview (tidak dihantar)" }, text, cfg.mode);
    return { ok: true, detail: "preview" };
  }
  // The groups are independent: post to them at the same time (HTTP only, no DB pool use).
  const { device } = await cfgDevice(cfg);
  const results = await Promise.all(groups.map((g) => sendToGroup(device, g.jid, text).then((r) => ({ g, r }))));
  for (const { g, r } of results) await logSend(cfg, slot, g.jid, attempt, lives, r, text, cfg.mode);
  const bad = results.filter((x) => !x.r.ok);
  return { ok: !bad.length, detail: bad.length ? bad.map((x) => `${x.g.name}: ${x.r.detail}`).join("; ") : `${results.length} group` };
}

export type RunResult = { id: number; action: string; detail?: string };

export async function runLiveWaReports(): Promise<RunResult[]> {
  const cfgs = await db
    .prepare(
      `SELECT id, brand_user_id, name, accounts, groups, mode,
              to_char(anchor, 'YYYY-MM-DD HH24:MI:SS') AS anchor, sent, final_report, product,
              device_enc, default_device
         FROM wa_live_reports WHERE mode <> 'off' ORDER BY id`
    )
    .all<WaReportCfg>();
  const out: RunResult[] = [];
  for (const cfg of cfgs) {
    try {
      out.push(await runOne({ ...cfg, groups: Array.isArray(cfg.groups) ? cfg.groups : [] }));
    } catch (e: any) {
      out.push({ id: cfg.id, action: "error", detail: String(e?.message || e).slice(0, 200) });
    }
  }
  return out;
}

/* ── The schedule, as a pure decision (unit-testable) ─────────────── */

export type WaState = { anchor: string | null; sent: number; final_report: boolean };
export type Decision =
  | { kind: "idle" }
  | { kind: "wait-final" }
  | { kind: "end"; final: { slotMs: number; items: Item[] } | null }
  | { kind: "wait"; anchor: number; sent: number; k: number; next: number }
  | { kind: "due"; anchor: number; k: number; slotMs: number; items: Item[] };

/** The LIVEs a 30-min report shows: on air now, plus those that ended since the previous slot. */
const slotItems = (items: Item[], slotMs: number) => items.filter((i) => i.onAir || (i.end && wallMs(i.end) > slotMs - SLOT_MS));

export function decide(st: WaState, items: Item[], now: number): Decision {
  const onAir = items.filter((i) => i.onAir);
  if (!onAir.length) {
    if (!st.anchor) return { kind: "idle" };
    // Session over. Its LIVEs = the listed ones that ended after the session anchor.
    const session = items.filter((i) => i.end && wallMs(i.end) > wallMs(st.anchor!));
    const lastEnd = Math.max(0, ...session.map((i) => wallMs(i.end!)));
    const final = st.final_report && st.sent >= 1 && session.length > 0;
    if (final && now - lastEnd < FINAL_DELAY_MS) return { kind: "wait-final" };
    return { kind: "end", final: final ? { slotMs: Math.round(lastEnd / (5 * 60_000)) * 5 * 60_000, items: session } : null };
  }
  // Anchor: the stored one, unless a new majority started off its 30-min grid after the last
  // report (re-anchor: e.g. an early starter set it, or a new session overlaps a straggler).
  const major = majorityStart(onAir);
  let anchor = st.anchor ? wallMs(st.anchor) : major;
  let sent = st.anchor ? st.sent : 0;
  const fresh = onAir.filter((i) => wallMs(i.start) >= anchor + sent * SLOT_MS - 5 * 60_000).length;
  if (st.anchor && major > anchor && (major - anchor) % SLOT_MS !== 0 && fresh * 2 > onAir.length) {
    anchor = major;
    sent = 0;
  }
  const k = Math.floor((now - anchor) / SLOT_MS);
  if (k < 1 || k <= sent) return { kind: "wait", anchor, sent, k, next: anchor + Math.max(1, sent + 1) * SLOT_MS };
  const slotMs = anchor + k * SLOT_MS;
  return { kind: "due", anchor, k, slotMs, items: slotItems(items, slotMs) };
}

async function runOne(cfg: WaReportCfg): Promise<RunResult> {
  const now = nowWall();
  const items = await liveItems(cfg);
  const d = decide(cfg, items, now);
  const done = (ok: boolean, detail: string, slot?: string) =>
    db
      .prepare(`UPDATE wa_live_reports SET ${slot ? "last_slot = ?::timestamp, " : ""}last_at = now(), last_ok = ?, last_error = ? WHERE id = ?`)
      .run(...(slot ? [slot] : []), ok, ok ? null : detail, cfg.id);

  if (d.kind === "idle" || d.kind === "wait-final") return { id: cfg.id, action: d.kind };

  if (d.kind === "end") {
    // Close the session (one closer even if two cron runs overlap), then the closing report.
    const closed = await db
      .prepare("UPDATE wa_live_reports SET anchor = NULL, sent = 0, updated_at = now() WHERE id = ? AND sent = ? AND anchor = ?::timestamp RETURNING id")
      .get(cfg.id, cfg.sent, cfg.anchor);
    if (!closed) return { id: cfg.id, action: "claimed-elsewhere" };
    if (!d.final) return { id: cfg.id, action: "session-end" };
    const slot = wallStr(d.final.slotMs);
    const n = byAccount(d.final.items).length;
    const r = await deliver(cfg, slot, reportText(d.final.slotMs, d.final.items, true), n, cfg.groups, 1);
    await done(r.ok, r.detail, slot);
    return { id: cfg.id, action: cfg.mode === "send" ? "sent-final" : "preview-final", detail: `${slot.slice(11, 16)} · ${n} akaun · ${r.detail}` };
  }

  if (d.kind === "wait") {
    // Retry a retryable group failure of the slot just sent (once, within 10 min of the slot).
    if (d.k >= 1 && d.k === d.sent && cfg.mode === "send" && now - (d.anchor + d.k * SLOT_MS) < RETRY_WINDOW_MS) {
      const slotMs = d.anchor + d.k * SLOT_MS;
      const slot = wallStr(slotMs);
      const last = await db
        .prepare(
          `SELECT DISTINCT ON (group_jid) group_jid, ok, retryable, attempt, EXTRACT(EPOCH FROM now() - created_at)::int AS age
             FROM wa_live_report_log WHERE report_id = ? AND slot = ?::timestamp AND group_jid IS NOT NULL AND mode = 'send'
            ORDER BY group_jid, created_at DESC`
        )
        .all<{ group_jid: string; ok: boolean; retryable: boolean; attempt: number; age: number }>(cfg.id, slot);
      const redo = last.filter((x) => !x.ok && x.retryable && x.attempt < MAX_ATTEMPTS && x.age >= 25);
      const groups = cfg.groups.filter((g) => redo.some((x) => x.group_jid === g.jid));
      if (groups.length) {
        const show = slotItems(items, slotMs);
        const r = await deliver(cfg, slot, reportText(slotMs, show), byAccount(show).length, groups, 2);
        await done(r.ok, r.detail);
        return { id: cfg.id, action: "retry", detail: r.detail };
      }
    }
    // Keep the first anchor / a re-anchor so the next due time is stable.
    if (!cfg.anchor || wallStr(d.anchor) !== cfg.anchor || d.sent !== cfg.sent)
      await db
        .prepare("UPDATE wa_live_reports SET anchor = ?::timestamp, sent = ?, updated_at = now() WHERE id = ? AND sent = ? AND anchor IS NOT DISTINCT FROM ?::timestamp")
        .run(wallStr(d.anchor), d.sent, cfg.id, cfg.sent, cfg.anchor);
    return { id: cfg.id, action: "wait", detail: `next ${wallStr(d.next).slice(11, 16)}` };
  }

  // Due: claim the slot (one sender even if two cron runs overlap), then build and send.
  const slot = wallStr(d.slotMs);
  const claim = await db
    .prepare(
      `UPDATE wa_live_reports SET anchor = ?::timestamp, sent = ?, last_slot = ?::timestamp, updated_at = now()
        WHERE id = ? AND sent = ? AND anchor IS NOT DISTINCT FROM ?::timestamp RETURNING id`
    )
    .get(wallStr(d.anchor), d.k, slot, cfg.id, cfg.sent, cfg.anchor);
  if (!claim) return { id: cfg.id, action: "claimed-elsewhere" };
  const n = byAccount(d.items).length;
  const r = await deliver(cfg, slot, reportText(d.slotMs, d.items), n, cfg.groups, 1);
  await done(r.ok, r.detail);
  return { id: cfg.id, action: cfg.mode === "send" ? "sent" : "preview", detail: `${slot.slice(11, 16)} · ${n} akaun · ${r.detail}` };
}

/** The report as it would be right now (admin preview / manual test post). */
export async function previewNow(cfg: DataCfg): Promise<{ text: string; lives: number; onAir: number; slot: string }> {
  const items = await liveItems(cfg);
  const onAir = items.filter((i) => i.onAir);
  const now = nowWall();
  const slotMs = Math.floor(now / 60_000) * 60_000;
  // Nobody on air: show today's listed LIVEs (none yet → yesterday's) so the format can be checked.
  const today = wallStr(now).slice(0, 10), yest = wallStr(now - 86_400_000).slice(0, 10);
  const day = items.some((i) => i.start.startsWith(today)) ? today : yest;
  const show = onAir.length ? items.filter((i) => i.onAir || (i.end && wallMs(i.end) > now - SLOT_MS)) : items.filter((i) => i.start.startsWith(day));
  return { text: reportText(slotMs, show), lives: byAccount(show).length, onAir: byAccount(onAir).length, slot: wallStr(slotMs) };
}

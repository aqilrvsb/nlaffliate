import crypto from "crypto";
import db from "@/lib/db";
import { decryptToken, ttFetch, TikTokError } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { scopeOk } from "@/lib/adsWrite";
import { localParts, validTz } from "@/lib/roiProtection";
import { localToDate } from "@/lib/adsSession";

/**
 * TikTok's change log for the brand's GMV Max ad accounts: changes made directly in TikTok Ads
 * Manager (or by another tool) that are not in our own audit log. They are merged into the
 * ROI-protection counters (lib/roiProtection.ts) and shown in "Sejarah perubahan".
 *
 * Change Log API (v1.3, async, read only):
 *   POST /changelog/task/create/    { advertiser_id, start_time, end_time, timezone, operation_types } → task_id
 *   GET  /changelog/task/check/     { advertiser_id, task_id } → status PROCESSING | SUCCESS | FAILED
 *   GET  /changelog/task/download/  { advertiser_id, task_id } → changelog: "{'file_data': b'<CSV>', 'file_name': …}"
 * CSV: a few summary lines, then "Time,Object type (older: log_object_type),Object ID,Object,Operator,Source,App ID,Activity details";
 * Activity details is JSON: [{"action": "Change ", "name": "Budget", "before_after": [{"before": "b'50.00 USD'", "after": …}]}].
 *
 * Only a human opening Run Iklan GMV triggers a read, at most once per ad account every 10 minutes,
 * for the last 4 days in the ad account's time zone. Our own app's changes (App ID = our app) are
 * flagged `ours` and not counted twice. Demo brands get a simulated entry or two per day.
 */

export type ClKind = "roi" | "budget" | "pause" | "enable" | "delete" | "create" | "other";
export type ClItem = { action: string | null; name: string | null; before: string | null; after: string | null };
export type ClRow = {
  at_local: string; object_type: string | null; object_id: string | null; section: string | null;
  operator: string | null; source: string | null; app_id: string | null; items: ClItem[]; line: string;
};
export type ClSync = { state: "fresh" | "pending" | "done" | "none" | "error"; note: string | null; updated_at: string | null; added: number };

const FRESH_MIN = 10;     // re-read an ad account at most every 10 minutes
const TASK_MAX_MIN = 15;  // a task still "processing" after this is abandoned
const BACKOFF_MIN = 10;   // after an error, wait before asking TikTok again
const WINDOW_DAYS = 3;    // today + 3 days back (the 3-day "let TikTok re-learn" window)
const KEEP_DAYS = 35;

export const CL_NOTE = {
  reconnect: "Sambung semula akaun iklan TikTok untuk membaca log perubahan TikTok.",
  scope: "Token TikTok ini belum boleh membaca log perubahan (Change Log) — sambung semula akaun iklan TikTok.",
  limited: "TikTok hadkan permintaan — log perubahan TikTok akan dibaca semula kemudian.",
  failed: "Tidak dapat membaca log perubahan TikTok. Cuba lagi sebentar.",
  format: "Format log perubahan TikTok tidak dikenali — perubahan terus di TikTok Ads Manager belum dikira.",
} as const;

/* ── Parsing (pure) ─────────────────────────────────────────────── */

/** The body of a Python bytes literal (between its quotes) → UTF-8 text. */
export function pyBytes(body: string): string {
  const ch = Array.from(body);
  const out: number[] = [];
  const push = (s: string) => { for (const b of Buffer.from(s, "utf8")) out.push(b); };
  for (let i = 0; i < ch.length; i++) {
    const c = ch[i];
    if (c !== "\\" || i + 1 >= ch.length) { push(c); continue; }
    const n = ch[++i];
    if (n === "n") out.push(10);
    else if (n === "r") out.push(13);
    else if (n === "t") out.push(9);
    else if (n === "\\" || n === "'" || n === '"') out.push(n.charCodeAt(0));
    else if (n === "x" && /^[0-9a-fA-F]{2}$/.test((ch[i + 1] ?? "") + (ch[i + 2] ?? ""))) {
      out.push(parseInt(ch[i + 1] + ch[i + 2], 16));
      i += 2;
    } else { out.push(92); push(n); }
  }
  return Buffer.from(out).toString("utf8");
}

const HEADER_RX = /(^|\n)\s*time\s*,/i;

/** The CSV text inside TikTok's download answer (Python-repr string, plain CSV, object or base64). */
export function csvText(raw: unknown): string | null {
  if (raw && typeof raw === "object") {
    const fd = (raw as Record<string, unknown>).file_data;
    return typeof fd === "string" ? csvText(fd) : null;
  }
  if (typeof raw !== "string" || !raw.trim()) return null;
  // Since Dec 2026 the answer is JSON text: {"file_data":"b'<CSV>'","file_name":"….csv"}.
  if (raw.trim().startsWith("{")) {
    try { return csvText(JSON.parse(raw)); } catch { /* the older Python-repr text, below */ }
  }
  const m = /["']file_data["']\s*:\s*b(['"])/.exec(raw);
  if (m) {
    const q = m[1];
    const start = m.index + m[0].length;
    let i = start;
    while (i < raw.length && raw[i] !== q) i += raw[i] === "\\" ? 2 : 1;
    return pyBytes(raw.slice(start, i));
  }
  const s = raw.trim();
  const b = /^b(['"])([\s\S]*)\1$/.exec(s);
  if (b) return pyBytes(b[2]);
  if (HEADER_RX.test(s)) return s;
  if (/^[A-Za-z0-9+/=\s]+$/.test(s)) {
    const t = Buffer.from(s, "base64").toString("utf8");
    if (HEADER_RX.test(t)) return t;
  }
  return null;
}

/** RFC 4180-ish CSV (quoted fields, "" escapes, CRLF), fields trimmed, blank rows dropped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let f = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c !== '"') f += c;
      else if (text[i + 1] === '"') { f += '"'; i++; }
      else q = false;
    } else if (c === '"' && !f.trim()) { q = true; f = ""; }
    else if (c === ",") { row.push(f.trim()); f = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(f.trim()); rows.push(row); row = []; f = "";
    } else f += c;
  }
  if (f.trim() || row.length) { row.push(f.trim()); rows.push(row); }
  return rows.filter((r) => r.some((x) => x !== ""));
}

const str = (v: unknown) => (v == null ? null : String(v).trim() || null);
/** "b'50.00 USD'" → "50.00 USD". */
function unbytes(v: unknown): string | null {
  const s = str(v);
  if (s == null) return null;
  const m = /^b(['"])([\s\S]*)\1$/.exec(s);
  return (m ? pyBytes(m[2]) : s).slice(0, 300) || null;
}

function activity(s: string): ClItem[] {
  let arr: unknown;
  try { arr = JSON.parse(s); } catch { return s ? [{ action: null, name: s.slice(0, 300), before: null, after: null }] : []; }
  const list = Array.isArray(arr) ? arr : [arr];
  const out: ClItem[] = [];
  for (const it of list as any[]) {
    const action = str(it?.action), name = str(it?.name);
    const pairs: any[] = Array.isArray(it?.before_after) && it.before_after.length ? it.before_after : [null];
    for (const p of pairs) out.push({ action, name, before: unbytes(p?.before), after: unbytes(p?.after) });
  }
  return out;
}

/** The outline of an answer we could not read, for the task row: key names, types and the first characters of each
 *  text with digits and e-mails masked. Never a full value. */
export function shapeOf(raw: unknown, depth = 0): string {
  const mask = (t: string) => t.replace(/[^\s"',;:]+@[^\s"',;:]+/g, "@").replace(/\d/g, "9").replace(/\r?\n/g, "¶");
  if (typeof raw === "string") return `str${raw.length}<${mask(raw.slice(0, depth ? 220 : 420))}>`;
  if (Array.isArray(raw)) return `arr${raw.length}[${raw.length && depth < 3 ? shapeOf(raw[0], depth + 1) : ""}]`;
  if (raw && typeof raw === "object")
    return `{${Object.entries(raw).slice(0, 12).map(([k, v]) => `${k}:${depth < 3 ? shapeOf(v, depth + 1) : typeof v}`).join(",")}}`;
  return typeof raw;
}

/** TikTok's download answer → rows (null when the format is not recognised). */
export function parseChangelog(raw: unknown): ClRow[] | null {
  const text = csvText(raw);
  if (text == null) return null;
  const rows = parseCsv(text);
  const h = rows.findIndex((r) => r[0]?.toLowerCase() === "time");
  // No header: an empty file, or only the summary lines ("Budget changes,0") = no changes.
  if (h < 0) return rows.every((r) => /changes?$/i.test(r[0] ?? "") && /^\d+$/.test(r[1] ?? "")) ? [] : null;
  const head = rows[h].map((x) => x.toLowerCase().replace(/[\s_]+/g, " ").trim());
  const col = (name: string) => head.indexOf(name);
  const ix = {
    time: col("time"), type: Math.max(col("log object type"), col("object type")), id: col("object id"), object: col("object"),
    operator: col("operator"), source: col("source"), app: col("app id"), details: col("activity details"),
  };
  const at = (r: string[], i: number) => (i >= 0 ? str(r[i]) : null);
  const out: ClRow[] = [];
  for (const r of rows.slice(h + 1)) {
    const tm = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(r[ix.time] ?? "");
    if (!tm) continue;
    out.push({
      at_local: `${tm[1]} ${tm[2]}`, object_type: at(r, ix.type), object_id: at(r, ix.id), section: at(r, ix.object),
      operator: at(r, ix.operator), source: at(r, ix.source), app_id: at(r, ix.app),
      items: activity(ix.details >= 0 ? r[ix.details] ?? "" : ""), line: JSON.stringify(r),
    });
  }
  return out;
}

/** What one change means for ROI protection / the history label. */
export function classify(section: string | null, it: ClItem): ClKind {
  const a = (it.action ?? "").toLowerCase(), n = (it.name ?? "").toLowerCase();
  const sec = (section ?? "").toLowerCase(), after = (it.after ?? "").toLowerCase();
  if (a.startsWith("delete")) return "delete";
  if (a.startsWith("create")) return "create";
  if (/\b(roi|roas)\b|return on ad spend/.test(n)) return "roi";
  if (/status/.test(sec) || /status/.test(n)) {
    if (/^(disable|paused?|off|inactive|not delivering)/.test(after)) return "pause";
    if (/^(enable|on|active|delivering)/.test(after)) return "enable";
  }
  if (/budget/.test(n)) return "budget";
  return "other";
}

const numOf = (s: string | null) => {
  const m = /-?\d+(?:\.\d+)?/.exec((s ?? "").replace(/,/g, ""));
  return m ? Number(m[0]) : null;
};

/* ── Storage ────────────────────────────────────────────────────── */

type Entry = {
  k: string; at: Date; at_local: string; object_type: string | null; object_id: string | null; campaign_id: string | null;
  section: string | null; operator: string | null; source: string | null; app_id: string | null; ours: boolean;
  action: string | null; field: string | null; before: string | null; after: string | null; kind: ClKind;
  before_num: number | null; after_num: number | null;
};
const COLS = ["brand_user_id", "advertiser_id", "k", "at", "at_local", "object_type", "object_id", "campaign_id", "section", "operator",
  "source", "app_id", "ours", "action", "field", "before", "after", "kind", "before_num", "after_num"];

async function store(bid: number, adv: string, entries: Entry[]): Promise<number> {
  let added = 0;
  for (let i = 0; i < entries.length; i += 80) {
    const chunk = entries.slice(i, i + 80);
    const vals = chunk.map(() => `(${COLS.map(() => "?").join(", ")})`).join(", ");
    const params = chunk.flatMap((e) => [bid, adv, e.k, e.at.toISOString(), e.at_local, e.object_type, e.object_id, e.campaign_id, e.section,
      e.operator, e.source, e.app_id, e.ours, e.action, e.field, e.before, e.after, e.kind, e.before_num, e.after_num]);
    const r = await db
      .prepare(`INSERT INTO ads_tt_changelog (${COLS.join(", ")}) VALUES ${vals}
                ON CONFLICT (brand_user_id, advertiser_id, k) DO NOTHING RETURNING id`)
      .all<{ id: number }>(...params);
    added += r.length;
  }
  await db.prepare("DELETE FROM ads_tt_changelog WHERE brand_user_id = ? AND at < now() - make_interval(days => ?)").run(bid, KEEP_DAYS);
  return added;
}

async function knownCampaigns(bid: number, adv: string): Promise<Set<string>> {
  const rows = await db
    .prepare("SELECT DISTINCT campaign_id FROM tiktok_gmv_campaign_daily WHERE brand_user_id = ? AND advertiser_id = ?")
    .all<{ campaign_id: string }>(bid, adv);
  return new Set(rows.map((r) => r.campaign_id));
}

function toEntries(rows: ClRow[], tz: string, known: Set<string>): Entry[] {
  const app = process.env.TIKTOK_ADS_APP_ID || "";
  const out: Entry[] = [];
  for (const r of rows) {
    const at = localToDate(r.at_local.replace(" ", "T"), tz);
    if (Number.isNaN(at.getTime())) continue;
    const items = r.items.length ? r.items : [{ action: null, name: null, before: null, after: null }];
    items.forEach((it, i) => {
      const kind = classify(r.section, it);
      out.push({
        k: crypto.createHash("sha1").update(`${r.line}#${i}`).digest("hex"),
        at, at_local: r.at_local, object_type: r.object_type, object_id: r.object_id,
        campaign_id: r.object_id && known.has(r.object_id) ? r.object_id : null,
        section: r.section, operator: r.operator, source: r.source, app_id: r.app_id, ours: !!app && r.app_id === app,
        action: it.action, field: it.name, before: it.before, after: it.after, kind,
        before_num: kind === "roi" ? numOf(it.before) : null, after_num: kind === "roi" ? numOf(it.after) : null,
      });
    });
  }
  return out;
}

/* ── Sync (one human page open) ─────────────────────────────────── */

type TaskRow = { task_id: string | null; status: string; age: number; done_age: number | null; error_code: number | null };

const setTask = (bid: number, adv: string, sql: string, ...p: unknown[]) =>
  db.prepare(`UPDATE ads_tt_changelog_tasks SET ${sql} WHERE brand_user_id = ? AND advertiser_id = ?`).run(...p, bid, adv);

function noteOf(code: number | null): string | null {
  if (code === 40001) return CL_NOTE.scope;
  if (code === 40100) return CL_NOTE.limited;
  // A change-log format we can't parse is our problem, not the brand's: no line on their page. It stays in
  // ads_tt_changelog_tasks (error_code -2, error_message) and the server log for us.
  if (code === -2) return null;
  return CL_NOTE.failed;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function syncOne(bid: number, token: string, adv: string, tz: string): Promise<Omit<ClSync, "updated_at">> {
  const t = await db
    .prepare(
      `SELECT task_id, status, extract(epoch FROM now() - created_at) / 60 AS age,
              extract(epoch FROM now() - done_at) / 60 AS done_age, error_code
         FROM ads_tt_changelog_tasks WHERE brand_user_id = ? AND advertiser_id = ?`
    )
    .get<TaskRow>(bid, adv);
  if (t?.status === "SUCCESS" && t.done_age != null && Number(t.done_age) < FRESH_MIN) return { state: "fresh", note: null, added: 0 };
  if ((t?.status === "ERROR" || t?.status === "FAILED") && Number(t.age) < BACKOFF_MIN)
    return { state: "error", note: noteOf(t.error_code), added: 0 };

  const fail = async (e: unknown, code?: number) => {
    const c = code ?? (e instanceof TikTokError ? e.code : null);
    const perm = c === 40001 || /permission/i.test(String((e as any)?.message ?? ""));
    const msg = String((e as any)?.message ?? e ?? "").slice(0, c === -2 ? 940 : 200);
    await setTask(bid, adv, "status = 'ERROR', error_code = ?, error_message = ?", perm ? 40001 : c, msg);
    return { state: "error" as const, note: noteOf(perm ? 40001 : c), added: 0 };
  };

  let taskId = t?.status === "PROCESSING" && Number(t.age) < TASK_MAX_MIN ? t.task_id : null;
  if (!taskId) {
    // Claim the ad account so two open tabs never start two tasks.
    const claimed = await db
      .prepare(
        `INSERT INTO ads_tt_changelog_tasks (brand_user_id, advertiser_id, status) VALUES (?, ?, 'CREATING')
         ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE
            SET task_id = NULL, status = 'CREATING', created_at = now(), error_code = NULL, error_message = NULL
          WHERE NOT (ads_tt_changelog_tasks.status = 'CREATING' AND ads_tt_changelog_tasks.created_at > now() - interval '1 minute')
            AND NOT (ads_tt_changelog_tasks.status = 'PROCESSING' AND ads_tt_changelog_tasks.created_at > now() - make_interval(mins => ?))
            AND NOT (ads_tt_changelog_tasks.status = 'SUCCESS' AND ads_tt_changelog_tasks.done_at > now() - make_interval(mins => ?))
            AND NOT (ads_tt_changelog_tasks.status IN ('ERROR', 'FAILED') AND ads_tt_changelog_tasks.created_at > now() - make_interval(mins => ?))
         RETURNING advertiser_id`
      )
      .get(bid, adv, TASK_MAX_MIN, FRESH_MIN, BACKOFF_MIN);
    if (!claimed) return { state: "pending", note: null, added: 0 };
    const now = localParts(new Date(), tz);
    const start = new Date(`${now.day}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - WINDOW_DAYS);
    try {
      const d = await ttFetch("/changelog/task/create/", {
        token, method: "POST", timeoutMs: 10_000,
        body: {
          advertiser_id: adv, start_time: `${start.toISOString().slice(0, 10)} 00:00:00`, end_time: `${now.day} ${now.time}:00`,
          timezone: tz, operation_types: ["CREATE", "STATUS", "UPDATE", "DELETE"],
        },
      });
      taskId = d?.task_id != null ? String(d.task_id) : null;
      if (!taskId) return fail(new Error("no task_id"));
      await setTask(bid, adv, "task_id = ?, status = 'PROCESSING'", taskId);
    } catch (e) {
      return fail(e);
    }
    await sleep(2500);
  }

  try {
    const c = await ttFetch("/changelog/task/check/", { token, query: { advertiser_id: adv, task_id: taskId }, timeoutMs: 10_000 });
    const st = String(c?.status ?? "");
    if (st === "FAILED") {
      await setTask(bid, adv, "status = 'FAILED', error_code = NULL, error_message = 'task FAILED'");
      return { state: "error", note: CL_NOTE.failed, added: 0 };
    }
    if (st !== "SUCCESS") return { state: "pending", note: null, added: 0 };
    const dl = await ttFetch("/changelog/task/download/", { token, query: { advertiser_id: adv, task_id: taskId }, timeoutMs: 15_000 });
    if (String(dl?.status ?? "SUCCESS") === "PROCESSING") return { state: "pending", note: null, added: 0 };
    const rows = parseChangelog(dl?.changelog ?? dl);
    if (rows == null) {
      const shape = shapeOf(dl).slice(0, 900);
      console.error("ads changelog: unrecognised format", bid, adv, shape);
      return fail(new Error(`unrecognised change log format ${shape}`), -2);
    }
    const added = await store(bid, adv, toEntries(rows, tz, await knownCampaigns(bid, adv)));
    await setTask(bid, adv, "status = 'SUCCESS', done_at = now(), entries = ?", rows.length);
    return { state: "done", note: null, added };
  } catch (e) {
    return fail(e);
  }
}

/** Demo brands: one ROI change on a LIVE campaign and one budget change on a Product campaign per day, "made in Ads Manager". */
async function demoSync(bid: number): Promise<number> {
  const camps = await db
    .prepare(
      `SELECT DISTINCT ON (d.advertiser_id, d.promotion_type) d.advertiser_id, d.campaign_id, d.promotion_type,
              d.roas_bid::float AS roas, d.target_roi_budget::float AS budget, l.timezone
         FROM tiktok_gmv_campaign_daily d
         JOIN tiktok_ads_links l ON l.brand_user_id = d.brand_user_id AND l.advertiser_id = d.advertiser_id AND l.selected
        WHERE d.brand_user_id = ? AND d.operation_status = 'ENABLE' AND d.stat_date >= current_date - 2 AND d.roas_bid IS NOT NULL
        ORDER BY d.advertiser_id, d.promotion_type, d.stat_date DESC, d.campaign_id`
    )
    .all<{ advertiser_id: string; campaign_id: string; promotion_type: string; roas: number; budget: number | null; timezone: string | null }>(bid);
  let added = 0;
  for (const c of camps) {
    const tz = validTz(c.timezone);
    const now = localParts(new Date(), tz);
    const live = c.promotion_type === "LIVE";
    // Earlier today, never in the future (09:15 / 10:40, or 15 minutes ago when it is earlier than that).
    const want = localToDate(`${now.day}T${live ? "09:15" : "10:40"}`, tz).getTime();
    const dayStart = localToDate(`${now.day}T00:01`, tz).getTime();
    const at = new Date(Math.max(dayStart, Math.min(want, Date.now() - 15 * 60_000)));
    const p = localParts(at, tz);
    const before = live ? Math.max(1, Math.round((c.roas - 0.5) * 10) / 10) : Math.max(50, (c.budget ?? 200) - 50);
    const after = live ? c.roas : c.budget ?? 200;
    const e: Entry = {
      k: `demo-${now.day}-${c.campaign_id}-${live ? "roi" : "budget"}`, at, at_local: `${p.day} ${p.time}`,
      object_type: "Campaign", object_id: c.campaign_id, campaign_id: c.campaign_id,
      section: live ? "Bidding & Optimization" : "Budget & Schedule", operator: "s***@agensi-sample.com", source: "TikTok Ads Manager",
      app_id: null, ours: false, action: "Change", field: live ? "ROI target" : "Budget",
      before: live ? before.toFixed(1) : `${before.toFixed(2)} MYR`, after: live ? after.toFixed(1) : `${after.toFixed(2)} MYR`,
      kind: live ? "roi" : "budget", before_num: live ? before : null, after_num: live ? after : null,
    };
    // PRODUCT: also a budget rise made by TikTok itself (as Promotion days would), for the "changed outside this app" banner.
    const extra: Entry[] = [];
    if (!live) {
      const pat = new Date(Math.max(dayStart, Math.min(localToDate(`${now.day}T08:00`, tz).getTime(), Date.now() - 20 * 60_000)));
      const pp = localParts(pat, tz);
      const b0 = c.budget ?? 200;
      extra.push({
        k: `demo-${now.day}-${c.campaign_id}-promo`, at: pat, at_local: `${pp.day} ${pp.time}`,
        object_type: "Campaign", object_id: c.campaign_id, campaign_id: c.campaign_id,
        section: "Budget & Schedule", operator: "System", source: "Promotion days",
        app_id: null, ours: false, action: "Change", field: "Budget",
        before: `${b0.toFixed(2)} MYR`, after: `${(b0 * 1.5).toFixed(2)} MYR`, kind: "budget", before_num: null, after_num: null,
      });
    }
    added += await store(bid, c.advertiser_id, [e, ...extra]);
  }
  return added;
}

/** Bring the brand's change logs up to date (at most every 10 minutes per ad account). Never throws for TikTok errors. */
export async function syncChangelog(bid: number): Promise<ClSync> {
  const conn = await db
    .prepare("SELECT demo, access_token_enc FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null }>(bid);
  if (!conn) return { state: "none", note: null, updated_at: null, added: 0 };
  if (conn.demo) {
    const added = await demoSync(bid);
    return { state: "done", note: null, updated_at: localParts(new Date(), "Asia/Kuala_Lumpur").time, added };
  }
  if (!conn.access_token_enc || !(await scopeOk(bid, "gmv_max")).ok)
    return { state: "none", note: CL_NOTE.reconnect, updated_at: null, added: 0 };

  const links = await db
    .prepare(
      `SELECT l.advertiser_id, l.timezone FROM tiktok_ads_links l
        WHERE l.brand_user_id = ? AND l.selected AND l.advertiser_id ~ '^[0-9]{5,25}$'
          AND EXISTS (SELECT 1 FROM tiktok_gmv_campaign_daily d WHERE d.brand_user_id = l.brand_user_id
                        AND d.advertiser_id = l.advertiser_id AND d.stat_date >= current_date - 30)
        ORDER BY l.advertiser_id`
    )
    .all<{ advertiser_id: string; timezone: string | null }>(bid);
  if (!links.length) return { state: "none", note: null, updated_at: null, added: 0 };

  const token = decryptToken(conn.access_token_enc);
  const results = await withTtContext(bid, "ui", 30_000, async () => {
    const out: Omit<ClSync, "updated_at">[] = [];
    for (const l of links) out.push(await syncOne(bid, token, l.advertiser_id, validTz(l.timezone)));
    return out;
  });
  const done = await db
    .prepare(
      `SELECT to_char(max(done_at) AT TIME ZONE 'Asia/Kuala_Lumpur', 'HH24:MI') AS at FROM ads_tt_changelog_tasks
        WHERE brand_user_id = ? AND status = 'SUCCESS'`
    )
    .get<{ at: string | null }>(bid);
  const added = results.reduce((s, r) => s + r.added, 0);
  const err = results.find((r) => r.state === "error");
  const state = results.some((r) => r.state === "pending") ? "pending"
    : err ? "error"
    : results.some((r) => r.state === "done") ? "done" : "fresh";
  return { state, note: err?.note ?? null, updated_at: done?.at ?? null, added };
}

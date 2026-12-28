import { createHash } from "crypto";
import db from "@/lib/db";

/**
 * Daily watchlog of TikTok's own API changes (Admin → Update TikTok). Reads four public pages, no login or token:
 *   breaking  — Marketing API "Breaking changes and deprecation timeline" (entry_date = the date it takes effect)
 *   marketing — Marketing API "What's new"
 *   mcp       — TikTok for Business MCP server changelog (month only)
 *   shop      — TikTok Shop Partner Center changelog
 * Each entry is one row in platform_updates; an entry TikTok edits comes back as new. One failing source never
 * stops the others, and a page that parses to nothing is reported as an error rather than "no changes".
 */
export type UpdateSource = "breaking" | "marketing" | "mcp" | "shop";
export const UPDATE_SOURCES: UpdateSource[] = ["breaking", "marketing", "mcp", "shop"];
export const UPDATE_STATUSES = ["new", "todo", "done", "skip", "old"] as const;
type Entry = { source: UpdateSource; date: string | null; category: string; title: string; body: string; action: string | null; url: string; relevant: boolean; key: string; docId?: string; deadline?: string | null };

const DOCS = "https://business-api.tiktok.com";
const SHOP = "https://partner.tiktokshop.com";
const SLUG: Record<Exclude<UpdateSource, "shop">, string> = {
  breaking: "breaking-changes-and-deprecation-timeline", marketing: "whats-new", mcp: "tiktok-for-business-mcp-server-changelog",
};
/** How far back "What's new" and the shop changelog are kept. */
const KEEP_DAYS = 120;
const BODY_MAX = 6000;
const DAY = 86_400_000;

// What this system uses: ads (GMV Max, Smart+, Manual), assets, audiences, reports; Shop = analytics only.
const RELEVANT = /gmv.?max|smart\+|smart_plus|\/campaign\/|\/adgroup\/|\/ad\/|\/report\/|\/bc\/|\/advertiser\/|\/oauth2?\/|\/identity\/|\/tt_video\/|\/dmp\/|\/pixel\/|\/comment\/|\/creative\/|\/file\/|spark ads|split.?test/i;
const SHOP_RELEVANT = /analytics|authori[sz]ation|^other$/i;

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 40);

/** Markdown / HTML of the docs → plain text with line breaks. */
export function plain(s: string): string {
  return s
    .replace(/\[([^\]]+)\]\((?:[^()\s]|\([^)]*\))*\)/g, "$1")
    .replace(/<br\s*\/?>|<\/p>|<\/ul>|<\/ol>/gi, "\n").replace(/<li>/gi, "\n• ").replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/\*\*|`/g, "").replace(/\\([|_*])/g, "$1")
    .replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{2,}/g, "\n").trim();
}

/** "December 18th, 2026" → 2026-12-18; "December, 2026" → 2026-12-01; anything else → null. */
export function docDate(s: string): string | null {
  const m = /([A-Za-z]{3,9})\.?\s*(\d{1,2})?(?:st|nd|rd|th)?,?\s*(20\d{2})/.exec(s);
  if (!m) return null;
  const mo = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[1].slice(0, 3).toLowerCase());
  if (mo < 0) return null;
  return `${m[3]}-${String(mo + 1).padStart(2, "0")}-${String(Number(m[2] ?? 1)).padStart(2, "0")}`;
}

/** Latest-wins "Effective date: January 31, 2027" of a shop notice about something being retired or limited; null = none ahead. */
export function shopDeadline(title: string, body: string, today: string): string | null {
  if (!/retire|sunset|deprecat|mandatory|required action|will no longer|important/i.test(`${title}\n${body}`)) return null;
  const dates = [...body.matchAll(/(?:effective|starting|from|on|by|before|after|until)[^\n.]{0,40}?((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+20\d{2})/gi)]
    .map((m) => docDate(m[1])).filter((d): d is string => !!d && d >= today).sort();
  return dates[0] ?? null;
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const firstLine = (s: string) => s.split("\n").map((x) => x.replace(/^• /, "").trim()).find(Boolean) ?? "";

/** Table rows of a docs page, `cols` cells each (extra pipes stay in the last cell). */
export function tableRows(md: string, cols: number): string[][] {
  const out: string[][] = [];
  for (const line of md.split(/\r?\n/)) {
    if (!line.startsWith("|") || /^\|[\s:|-]+\|?\s*$/.test(line) || /\{\d+%\}/.test(line)) continue;
    const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((x) => x.trim());
    if (cells.length < cols) continue;
    out.push([...cells.slice(0, cols - 1), cells.slice(cols - 1).join("|")]);
  }
  return out;
}

export function parseDocs(source: Exclude<UpdateSource, "shop">, md: string): Entry[] {
  const url = `${DOCS}/portal/docs/${SLUG[source]}/v1.3`;
  const make = (rawDate: string, category: string, body: string, action: string | null, title?: string): Entry => {
    const date = docDate(rawDate);
    return {
      source, date, category, title: cut(title || firstLine(body), 220), body: cut(body, BODY_MAX), action, url,
      relevant: source !== "mcp" && RELEVANT.test(`${category} ${body}`), key: sha([source, date ?? rawDate, body, action ?? ""].join("|").replace(/\s+/g, " ")),
    };
  };
  if (source === "breaking")
    return tableRows(md, 4).map(([d, ep, ch, act]) => {
      const what = plain(ch);
      return make(d, "Breaking change", `${what}\n\nEndpoint:\n${plain(ep)}`, cut(plain(act), BODY_MAX), firstLine(what));
    });
  if (source === "marketing") return tableRows(md, 4).map(([d, type, cat, ch]) => make(d, `${plain(cat)} · ${plain(type)}`, plain(ch), null));
  return tableRows(md, 3).map(([d, type, ch]) => make(d, plain(type), plain(ch), null));
}

async function getJson(url: string, init: RequestInit = {}): Promise<any> {
  const r = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  if (j?.code !== 0) throw new Error(`code ${j?.code}: ${String(j?.message ?? "").slice(0, 120)}`);
  return j.data;
}

const SHOP_Q = "aid=359713&locale=en-US";
async function shopEntries(): Promise<Entry[]> {
  const tree: any[] = (await getJson(`${SHOP}/api/v1/document/tree?workspace_id=3&${SHOP_Q}`))?.document_tree ?? [];
  const by = new Map(tree.map((d) => [String(d.document_id), d]));
  const root = tree.find((d) => !d.parent_id && /^changelog$/i.test(String(d.name)));
  if (!root) throw new Error("Changelog tidak dijumpai dalam senarai dokumen.");
  const inside = (d: any) => {
    for (let x = d, i = 0; x && i < 12; x = by.get(String(x.parent_id)), i++) if (x === root) return true;
    return false;
  };
  return tree.filter((d) => !d.is_dir && inside(d)).map((d) => {
    const at = Number(d.update_time) * 1000;
    const date = at > 0 ? new Date(at + 8 * 3_600_000).toISOString().slice(0, 10) : null;
    const category = String(by.get(String(d.parent_id))?.name ?? "");
    const title = cut(String(d.name).trim(), 220);
    return {
      source: "shop" as const, date, category, title, body: "", action: null, docId: String(d.document_id),
      url: d.document_path ? `${SHOP}/docv2/page/${d.document_path}` : `${SHOP}/docv2/changelog`,
      relevant: SHOP_RELEVANT.test(category), key: sha(["shop", d.document_id, d.update_time].join("|")),
    };
  });
}

/** Full text of new shop entries; an entry without it is still kept (title + link). */
async function fillShopBodies(list: Entry[]): Promise<void> {
  for (let i = 0; i < list.length; i += 10) {
    const part = list.slice(i, i + 10);
    try {
      const d = await getJson(`${SHOP}/api/v1/document/details?${SHOP_Q}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ document_id: part.map((e) => e.docId), workspace_id: "3" }),
      });
      const byTitle = new Map<string, string>((d?.document_detail_list ?? []).map((x: any) => [String(x.title).trim(), String(x.content ?? "")]));
      for (const e of part) e.body = cut(plain((byTitle.get(e.title) ?? "").replace(/^#+\s*/gm, "")), BODY_MAX);
    } catch { /* title + link are enough */ }
  }
}

const day = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);

async function runSource(source: UpdateSource): Promise<{ entries: number; added: number }> {
  const all = source === "shop" ? await shopEntries()
    : parseDocs(source, String((await getJson(`${DOCS}/gateway/api/doc/client/node/get/v2/?language=ENGLISH&content_slug=${SLUG[source]}&version=1.3`))?.content_data ?? ""));
  if (!all.length) throw new Error("Tiada entri dibaca — format halaman mungkin sudah berubah.");
  const since = day(Date.now() - KEEP_DAYS * DAY);
  const keep = [...new Map(all.filter((e) => source === "breaking" || !e.date || e.date >= since).map((e) => [e.key, e])).values()];
  const known = new Set((await db.prepare("SELECT entry_key FROM platform_updates WHERE source = ?").all<{ entry_key: string }>(source)).map((r) => r.entry_key));
  const first = known.size === 0;
  const fresh = keep.filter((e) => !known.has(e.key));
  if (source === "shop") {
    await fillShopBodies(fresh.slice(0, 80));
    for (const e of fresh) e.deadline = shopDeadline(e.title, e.body, day(Date.now()));
  }
  // First run = history: only the last 3 days and breaking changes still ahead count as new.
  const recent = day(Date.now() - 3 * DAY);
  for (const e of fresh) {
    const status = first && !((e.date ?? "") >= recent || (e.deadline && e.relevant)) ? "old" : "new";
    await db
      .prepare(
        `INSERT INTO platform_updates (source, entry_key, entry_date, category, title, body, action, url, relevant, status, deadline)
         VALUES (?, ?, ?::date, ?, ?, ?, ?, ?, ?, ?, ?::date) ON CONFLICT (entry_key) DO NOTHING`
      )
      .run(e.source, e.key, e.date, e.category.slice(0, 160), e.title || "(tanpa tajuk)", e.body, e.action, e.url, e.relevant, status, e.source === "breaking" ? e.date : e.deadline ?? null);
  }
  return { entries: keep.length, added: fresh.length };
}

/** Read every source once. Sequential: the DB pool is small. */
export async function runPlatformUpdates(): Promise<{ source: UpdateSource; ok: boolean; entries?: number; added?: number; error?: string }[]> {
  const out: { source: UpdateSource; ok: boolean; entries?: number; added?: number; error?: string }[] = [];
  for (const source of UPDATE_SOURCES) {
    let r: { entries: number; added: number } | null = null, error: string | null = null;
    try { r = await runSource(source); } catch (e: any) { error = String(e?.message ?? e).slice(0, 300); }
    await db
      .prepare(
        `INSERT INTO platform_update_sources AS s (source, last_try_at, last_ok_at, entries, added, error)
         VALUES (?, now(), CASE WHEN ?::text IS NULL THEN now() END, ?, ?, ?)
         ON CONFLICT (source) DO UPDATE SET last_try_at = now(), last_ok_at = COALESCE(excluded.last_ok_at, s.last_ok_at),
           entries = COALESCE(excluded.entries, s.entries), added = excluded.added, error = excluded.error`
      )
      .run(source, error, r?.entries ?? null, r?.added ?? 0, error);
    out.push(r ? { source, ok: true, ...r } : { source, ok: false, error: error ?? "" });
  }
  return out;
}

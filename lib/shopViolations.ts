import db from "@/lib/db";
import { cached, shopCtx } from "@/lib/marketInsight";
import { shopFetch } from "@/lib/tiktokShop";
import { withTtContext } from "@/lib/ttLimit";

/**
 * Seller Center → Account Health → Violation records, read only (GET /account_health/202612/shop_violations, permission
 * seller.account_health.read). Every record of the last year, also those that take no points: a removed product usually has none,
 * so the score alone looks fine. A record's detail adds the product's name, the exact words TikTok objected to and how to fix it.
 */
const PATH = "/account_health/202612/shop_violations", KEY = "sum:violations1", SCOPE = "seller.account_health.read", DETAILS = 12;
export type Call = (path: string, query: Record<string, unknown>) => Promise<any>;
export type Violation = {
  id: string; at: string; product_id: string | null; product: string | null; actions: { title: string; status: string; until: string | null }[];
  /** The penalty is in force now (a product stays removed until it is fixed or the appeal is won). */
  running: boolean; cancelled: boolean; reason: string; appeal: string; appeal_by: string | null; fix_by: string | null;
  explanation: string; advice: string; detailed: boolean;
};
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const s = (v: unknown, n: number) => String(v ?? "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").trim().slice(0, n);
const myt = (v: unknown) => { const t = Date.parse(String(v)); return Number.isFinite(t) ? new Date(t + 8 * 3600_000).toISOString().replace("T", " ").slice(0, 16) : null; };
const APPEAL: Record<string, string> = { IN_APPEAL: "in appeal", TO_APPEAL: "can still be appealed", EXPIRED_APPEAL: "appeal time has passed", TEMPORARY_FAILED_APPEAL: "appeal rejected, can appeal again" };

export function shapeViolation(r: any): Violation {
  const e = r?.violation_explanation ?? {}, st = r?.state ?? {}, o = r?.strategy_information ?? {}, ap = st.appeal_state ?? {}, co = st.correction_state ?? {};
  const actions = arr(e.enforcement_expression?.actions).map((a) => ({ title: s(a?.action_title || a?.action_detail, 160), status: s(a?.action_status, 20), until: myt(a?.action_end_time) }))
    .sort((a, b) => Number(/points?:/i.test(a.title)) - Number(/points?:/i.test(b.title))); // the penalty itself before its points
  const shown = arr(r?.violation_evidence?.product_modules).flatMap((m) => arr(m?.product_expressions));
  return {
    id: s(r?.violation_record_id, 30), at: myt(r?.create_time) ?? "", product_id: o.object_type === "PRODUCT" ? s(o.object_id, 30) || null : null, product: s(shown[0]?.product_name, 160) || null, actions,
    running: st.ticket_show_status === "ENFORCED" && actions.some((a) => a.status === "IN_PROGRESS" || a.status === "PENDING"), cancelled: st.ticket_show_status === "CANCELED" || st.ticket_show_status === "EXEMPTED",
    reason: s(e.reason, 200), appeal: APPEAL[ap.appeal_status] ?? s(ap.appeal_status, 40).toLowerCase().replace(/_/g, " "), appeal_by: ap.can_appeal ? myt(ap.appeal_expire_time) : null, fix_by: co.can_correct ? myt(co.correction_expire_time) : null,
    explanation: /chat|customer service|message/i.test(String(e.reason)) ? "" : s(e.detail, 900), // may quote a buyer's chat: never passed on
    advice: s(e.suggestion, 900), detailed: !!r?.violation_evidence,
  };
}

/** Newest first, back to `days` ago (TikTok keeps one year). partial = more were left. */
export async function readViolations(call: Call, days: number, maxPages: number): Promise<{ total: number; partial: boolean; records: Violation[] }> {
  const now = Date.now(), iso = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
  const base = { page_size: 100, locale: "en", create_time_ge: iso(now - days * 86400_000), create_time_lt: iso(now) }, records: Violation[] = [];
  let token = "", total = 0;
  for (let i = 0; i < maxPages; i++) {
    const d = await call(PATH, { ...base, ...(token ? { page_token: token } : {}) });
    // An answer without the list is a failed read, never "no violations".
    if (!Array.isArray(d?.violation_records) && Number(d?.total_count) !== 0) throw new Error("violation records: incomplete answer");
    records.push(...arr(d?.violation_records).map(shapeViolation));
    total = Number(d?.total_count) || records.length; token = String(d?.next_page_token ?? "");
    if (!token) break;
  }
  return { total, partial: !!token, records };
}
export const readViolation = async (call: Call, id: string) => { const d = await call(`${PATH}/${id}`, { locale: "en" }); return d?.violation_record ? shapeViolation(d.violation_record) : null; };

/** The newest penalties in force, with their detail (three at a time). */
export async function addDetails(call: Call, list: Violation[], max = DETAILS): Promise<void> {
  const want = list.filter((v) => v.running && !v.detailed).slice(0, max);
  for (let i = 0; i < want.length; i += 3)
    await Promise.all(want.slice(i, i + 3).map(async (v) => { const d = await readViolation(call, v.id).catch(() => null); if (d) Object.assign(v, d); }));
}

const caller = async (bid: number): Promise<Call | null> => {
  const c = await shopCtx(bid);
  return !c.demo && c.scopes.split(/[\s,]+/).includes(SCOPE) ? (path, query) => shopFetch(path, { token: c.token, cipher: c.cipher, query, timeoutMs: 20_000 }) : null;
};
/** null = the shop has not given the permission. */
export async function shopViolations(bid: number): Promise<{ total: number; partial: boolean; records: Violation[]; at: string } | null> {
  const call = await caller(bid);
  if (!call) return null;
  return cached(bid, KEY, 30, false, () => withTtContext(bid, "ui", 50_000, async () => {
    const d = await readViolations(call, 364, 5);
    await addDetails(call, d.records);
    const ids = [...new Set(d.records.filter((v) => !v.product && v.product_id).map((v) => v.product_id!))].slice(0, 300);
    const names = new Map(ids.length ? (await db.prepare(`SELECT product_id::text AS id, (array_agg(title ORDER BY stat_date DESC))[1] AS name FROM tiktok_shop_product_daily WHERE brand_user_id = ? AND title IS NOT NULL AND product_id::text IN (${ids.map(() => "?").join(", ")}) GROUP BY 1`).all<{ id: string; name: string }>(bid, ...ids)).map((r) => [r.id, r.name]) : []);
    for (const v of d.records) v.product ??= names.get(v.product_id ?? "") ?? null;
    return { ...d, at: myt(new Date().toISOString())! };
  }));
}
export async function shopViolation(bid: number, id: string): Promise<Violation | null> {
  const call = await caller(bid);
  return call ? withTtContext(bid, "ui", 25_000, () => readViolation(call, id)) : null;
}

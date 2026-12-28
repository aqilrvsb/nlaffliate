import db from "@/lib/db";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { scopeOk } from "@/lib/adsWrite";
import { NO_CONN, NO_SCOPE, getConn, smartAccounts, str } from "@/lib/adsSmart";

/**
 * Aset → Pra-semak Kreatif: TikTok's creative pre-review (What's New 21 Aug 2026).
 *   POST /creative/pre_review/task/create/  { advertiser_id, location_codes: ["MY"], is_ecommerce, material_list ≤5 }
 *   GET  /creative/pre_review/task/get/     { advertiser_id, task_id }   (~5 minutes per task)
 * It checks a video / image / ad text / landing URL against TikTok's ad policy BEFORE it is used, so a rejection is
 * found before a campaign is built (or a GMV Max video is added: is_ecommerce = true covers GMV Max + catalog ads).
 * A pre-review task changes nothing in the ad account and spends nothing, so it is not an ads write (lib/adsWrite.ts):
 * it runs on a person's click, and the task ids are kept here so the result can be read again later.
 * Demo brands: a fixed answer, nothing reaches TikTok.
 */

export type MatType = "VIDEO" | "IMAGE" | "AD_TEXT" | "LANDING_PAGE_URL";
const TYPES: MatType[] = ["VIDEO", "IMAGE", "AD_TEXT", "LANDING_PAGE_URL"];
export const PRE_MAX = 5;
const ID_RX = /^[\w.:\/-]{2,200}$/;
const URL_RX = /^https?:\/\/[^\s/$.?#][^\s]*$/i;

export type Material = { material_type: MatType; material_id: string; label?: string };
export type MatResult = { material_type: string; material_id: string; label: string | null; verdict: "pass" | "reject" | "review" | "unknown"; status: string; reasons: string[]; suggestions: string[] };
export type PreTask = {
  task_id: string; advertiser_id: string; is_ecommerce: boolean; created: string; status: "processing" | "done" | "failed";
  materials: Material[]; results: MatResult[]; raw_status: string | null; error: string | null;
  /** TikTok's last answer, trimmed (server-side only — the route strips it), to read an unexpected shape. */
  raw?: string | null;
};

type Ctx = { demo: boolean; token: string | null; adv: string };

export async function preContext(bid: number, adv: string): Promise<Ctx | null> {
  if (!/^\d{5,25}$/.test(adv) && !/^DEMO-\d+$/.test(adv)) return null;
  const conn = await getConn(bid);
  const demo = !!conn?.demo;
  if (!demo && (!conn?.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok)) throw new Error(conn?.access_token_enc ? NO_SCOPE : NO_CONN);
  if (!(await smartAccounts(bid, demo)).some((a) => a.advertiser_id === adv)) return null;
  return { demo, token: demo ? null : decryptToken(conn!.access_token_enc!), adv };
}

/** The person's materials, checked: ≤5, known types, IDs / URL / text in TikTok's shape. */
export function cleanMaterials(raw: unknown): Material[] {
  const list = Array.isArray(raw) ? raw : [];
  if (!list.length) throw new Error("Pilih sekurang-kurangnya satu bahan untuk disemak.");
  if (list.length > PRE_MAX) throw new Error("Maksimum 5 bahan dalam satu semakan.");
  const seen = new Set<string>();
  return list.map((m: any) => {
    const t = String(m?.material_type ?? "") as MatType;
    if (!TYPES.includes(t)) throw new Error("Jenis bahan tidak sah.");
    const id = String(m?.material_id ?? "").trim();
    if (t === "AD_TEXT") {
      if (!id) throw new Error("Teks iklan kosong.");
      if (id.length > 100) throw new Error("Teks iklan terlalu panjang (maksimum 100 aksara).");
    } else if (t === "LANDING_PAGE_URL") {
      if (!URL_RX.test(id) || id.length > 1000) throw new Error("URL laman pendaratan tidak sah.");
    } else if (!ID_RX.test(id)) throw new Error("ID video atau gambar tidak sah.");
    const k = `${t}:${id}`;
    if (seen.has(k)) throw new Error("Bahan yang sama dipilih dua kali.");
    seen.add(k);
    return { material_type: t, material_id: id, label: typeof m?.label === "string" ? m.label.slice(0, 120) : undefined };
  });
}

const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const strs = (v: unknown): string[] =>
  arr(v).map((x) => (typeof x === "string" ? x : str(x?.reject_reason ?? x?.reason ?? x?.content ?? x?.message ?? x?.suggestion ?? x?.desc ?? ""))).map((s) => s.trim()).filter(Boolean).slice(0, 8);
/** Fix hints sit inside each reject_info_list entry on the live API. */
const hints = (v: unknown): string[] =>
  arr(v).flatMap((x) => (x && typeof x === "object" ? [x.suggestion, ...(Array.isArray(x.suggestions) ? x.suggestions : [])] : [])).map((s) => str(s ?? "").trim()).filter(Boolean).slice(0, 8);

/** TikTok's answer → one row per material. Field names vary by version, so every known spelling is read. */
function normalize(d: any, materials: Material[]): { status: PreTask["status"]; raw: string | null; results: MatResult[] } {
  const raw = str(d?.task_status ?? d?.status ?? d?.review_status ?? "") || null;
  // Live answer (28 Dec 2026): { task_status, pre_review_result_list: [{ material_type, material_id, pre_review_status, reject_info_list, error_message }] }.
  // Results arrive per material while the task is still PROCESSING (text first, videos later).
  const list = arr(d?.pre_review_result_list ?? d?.material_results ?? d?.results ?? d?.result ?? d?.material_list ?? d?.list);
  const labels = new Map(materials.map((m) => [`${m.material_type}:${m.material_id}`, m.label ?? null]));
  const results: MatResult[] = list.map((x: any) => {
    const type = str(x?.material_type ?? x?.type);
    const id = str(x?.material_id ?? x?.id ?? x?.content);
    const st = str(x?.pre_review_status ?? x?.review_result ?? x?.review_status ?? x?.result ?? x?.status ?? x?.audit_status ?? "").toUpperCase();
    const verdict: MatResult["verdict"] = /PASS|APPROV|ACCEPT|SUCCESS/.test(st) ? "pass"
      : /REJECT|FAIL|DENY|NOT_PASS|VIOLAT/.test(st) ? "reject" : /PROCESS|REVIEW|PENDING|AUDIT/.test(st) ? "review" : "unknown";
    return {
      material_type: type, material_id: id, label: labels.get(`${type}:${id}`) ?? null, verdict, status: st || "—",
      reasons: [...strs(x?.reject_info_list ?? x?.reject_reasons ?? x?.reasons ?? x?.reject_info ?? x?.violation_reasons ?? x?.reason), ...(x?.error_message ? [str(x.error_message)] : [])].slice(0, 8),
      suggestions: [...hints(x?.reject_info_list), ...strs(x?.suggestions ?? x?.suggestion ?? x?.fix_suggestions)].slice(0, 8),
    };
  });
  const rs = raw?.toUpperCase() ?? "";
  const status: PreTask["status"] = /FAIL|ERROR/.test(rs) ? "failed"
    : /SUCCESS|DONE|FINISH|COMPLETE/.test(rs) || (results.length >= materials.length && results.every((r) => r.verdict !== "review" && r.verdict !== "unknown")) ? "done"
    : "processing";
  return { status, raw, results };
}

async function save(bid: number, t: PreTask) {
  await db
    .prepare(
      `INSERT INTO ads_account_cache (brand_user_id, advertiser_id, data, fetched_at) VALUES (?, ?, ?::text::jsonb, now())
       ON CONFLICT (brand_user_id, advertiser_id) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`
    )
    .run(bid, `${t.advertiser_id}:prereview:${t.task_id}`, JSON.stringify(t));
}

/** This brand's recent pre-review tasks for one ad account (newest first, last 30 days, ≤20). */
export async function listTasks(bid: number, adv: string): Promise<PreTask[]> {
  const rows = await db
    .prepare(
      `SELECT data FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id LIKE ? AND fetched_at > now() - interval '30 days'
        ORDER BY data->>'created' DESC LIMIT 20`
    )
    .all<{ data: PreTask }>(bid, `${adv}:prereview:%`);
  return rows.map((r) => r.data);
}

export async function createTask(bid: number, c: Ctx, materials: Material[], isEcom: boolean): Promise<PreTask> {
  const created = new Date(Date.now() + 8 * 3600_000).toISOString().replace("T", " ").slice(0, 16);
  if (c.demo || !c.token) {
    const t: PreTask = {
      task_id: `DEMO${Date.now()}`, advertiser_id: c.adv, is_ecommerce: isEcom, created, status: "done", materials, raw_status: "SUCCESS", error: null,
      results: materials.map((m, i) => ({
        material_type: m.material_type, material_id: m.material_id, label: m.label ?? null, verdict: i === 1 ? "reject" : "pass", status: i === 1 ? "REJECT" : "PASS",
        reasons: i === 1 ? ["Tuntutan kesihatan yang berlebihan (contoh demo)"] : [], suggestions: i === 1 ? ["Buang perkataan seperti 'sembuh' atau 'jamin'."] : [],
      })),
    };
    await save(bid, t);
    return t;
  }
  const d = await withTtContext(bid, "ui", 25_000, () =>
    ttFetch("/creative/pre_review/task/create/", {
      token: c.token!, method: "POST", bigIntSafe: true,
      body: { advertiser_id: c.adv, location_codes: ["MY"], is_ecommerce: isEcom, material_list: materials.map((m) => ({ material_type: m.material_type, material_id: m.material_id })) },
    }));
  const taskId = str(d?.task_id ?? d?.pre_review_task_id ?? "");
  if (!/^[\w-]{3,64}$/.test(taskId)) throw new Error("TikTok tidak memulangkan ID tugasan semakan.");
  const t: PreTask = { task_id: taskId, advertiser_id: c.adv, is_ecommerce: isEcom, created, status: "processing", materials, results: [], raw_status: null, error: null };
  await save(bid, t);
  return t;
}

/** Read one task again from TikTok (only while it is still processing) and keep the answer. */
export async function refreshTask(bid: number, c: Ctx, taskId: string): Promise<PreTask | null> {
  const row = await db
    .prepare("SELECT data FROM ads_account_cache WHERE brand_user_id = ? AND advertiser_id = ?")
    .get<{ data: PreTask }>(bid, `${c.adv}:prereview:${taskId}`);
  const t = row?.data;
  if (!t) return null;
  if (t.status !== "processing" || c.demo || !c.token) return t;
  try {
    const d = await withTtContext(bid, "ui", 20_000, () =>
      ttFetch("/creative/pre_review/task/get/", { token: c.token!, bigIntSafe: true, query: { advertiser_id: c.adv, task_id: taskId } }));
    const n = normalize(d, t.materials);
    const next: PreTask = { ...t, status: n.status, raw_status: n.raw, results: n.results.length ? n.results : t.results, error: null, raw: JSON.stringify(d ?? null).slice(0, 4000) };
    await save(bid, next);
    return next;
  } catch (e: any) {
    return { ...t, error: String(e?.message || e).slice(0, 200) };
  }
}

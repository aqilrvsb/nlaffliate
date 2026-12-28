import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { scopeOk } from "@/lib/adsWrite";
import { EMOJI, NO_CONN, NO_SCOPE, getConn, pages, smartAccounts, str } from "@/lib/adsSmart";
import { wizardContext } from "@/lib/adsWizard";

/**
 * Aset → Komen Iklan: comments under the account's video ads (paid + Spark) and its blocked-word list.
 * Reads (on open only, nothing stored — comments are read live and shown, never kept):
 *   GET /adgroup/get/ + /smart_plus/adgroup/get/   the ad groups to read comments from (TikTok searches by ad group)
 *   GET /comment/list/        one ad group, ≤30 days, newest first
 *   GET /blockedword/list/    the account's blocked words (≤500)
 * Writes, each on a human click through lib/adsWrite.ts:
 *   POST /comment/status/update/  HIDDEN / PUBLIC          key ttam:comment:status
 *   POST /comment/post/           reply to a first-level comment as a TT_USER / CUSTOMIZED_USER identity
 *                                 (BC_AUTH_TT is refused by TikTok)          key ttam:comment:reply
 *   POST /blockedword/create/     add words (a comment with one is shown only to its writer)  key ttam:blocked_word:create
 *   POST /blockedword/delete/     remove words                                                 key ttam:blocked_word:delete
 * Demo brands: fixed rows; writes rehearse (dry_run) and never reach TikTok.
 */

export const WORDS_MAX = 500;
const REPLY_MAX = 150;
const WORD_MAX_LEN = 50;
const ID_RX = /^\d{5,25}$/;

type Ctx = { demo: boolean; token: string | null; adv: string; currency: string };
export type AgRow = { id: string; name: string; campaign: string; kind: "manual" | "smart"; status: string };
export type CommentRow = {
  comment_id: string; text: string; author: string | null; created: string | null; likes: number; replies: number;
  hidden: boolean; pinned: boolean; type: string; ad_id: string; item_id: string; ad_name: string | null;
};
export type ReplyIdentity = { identity_id: string; identity_type: string; name: string };

export async function commentsContext(bid: number, adv: string): Promise<Ctx | null> {
  if (!ID_RX.test(adv) && !/^DEMO-\d+$/.test(adv)) return null;
  const conn = await getConn(bid);
  const demo = !!conn?.demo;
  if (!demo && (!conn?.access_token_enc || !(await scopeOk(bid, "smart_plus")).ok)) throw new Error(conn?.access_token_enc ? NO_SCOPE : NO_CONN);
  const acc = (await smartAccounts(bid, demo)).find((a) => a.advertiser_id === adv);
  if (!acc) return null;
  return { demo, token: demo ? null : decryptToken(conn!.access_token_enc!), adv, currency: acc.currency };
}

const myt = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/** The account's live / paused ad groups (Manual + Smart+), newest first, ≤300. */
export async function listAdgroups(bid: number, c: Ctx): Promise<AgRow[]> {
  if (c.demo || !c.token) return [
    { id: "900000000000000101", name: "Ad group demo A", campaign: "Kempen demo", kind: "manual", status: "ENABLE" },
    { id: "900000000000000102", name: "Ad group demo B", campaign: "Kempen Smart+ demo", kind: "smart", status: "ENABLE" },
  ];
  return withTtContext(bid, "ui", 25_000, async () => {
    const fields = { advertiser_id: c.adv };
    const [manual, smart] = await Promise.all([
      pages("/adgroup/get/", c.token!, fields, 100, 2).catch(() => [] as any[]),
      pages("/smart_plus/adgroup/get/", c.token!, fields, 100, 1).catch(() => [] as any[]),
    ]);
    const row = (x: any, kind: AgRow["kind"]): AgRow & { t: string } => ({
      id: str(x?.adgroup_id), name: str(x?.adgroup_name) || str(x?.adgroup_id), campaign: str(x?.campaign_name), kind,
      status: str(x?.operation_status), t: str(x?.create_time ?? x?.modify_time),
    });
    const seen = new Set<string>();
    return [...smart.map((x) => row(x, "smart")), ...manual.map((x) => row(x, "manual"))]
      .filter((g) => ID_RX.test(g.id) && !/DELETE/i.test(g.status) && !seen.has(g.id) && (seen.add(g.id), true))
      .sort((a, b) => b.t.localeCompare(a.t)).slice(0, 300).map(({ t: _t, ...g }) => g);
  });
}

/** One ad group's comments for the last `days` days (≤30, TikTok's window), newest first. */
export async function listComments(bid: number, c: Ctx, gid: string, days: number, page: number): Promise<{ comments: CommentRow[]; total_page: number }> {
  if (!ID_RX.test(gid)) throw new Error("Pilih ad group.");
  const d0 = Math.min(30, Math.max(1, Math.round(days) || 30));
  if (c.demo || !c.token) return {
    total_page: 1,
    comments: [
      { comment_id: "1", text: "Berapa harga untuk 2 botol?", author: "pembeli_demo", created: "2026-12-27 21:04", likes: 3, replies: 0, hidden: false, pinned: false, type: "COMMENT", ad_id: "1", item_id: "1", ad_name: "Iklan demo" },
      { comment_id: "2", text: "Scam ke ni?", author: "akaun_demo", created: "2026-12-27 20:11", likes: 0, replies: 1, hidden: false, pinned: false, type: "COMMENT", ad_id: "1", item_id: "1", ad_name: "Iklan demo" },
    ],
  };
  const now = Date.now();
  const d = await withTtContext(bid, "ui", 25_000, () =>
    ttFetch("/comment/list/", {
      token: c.token!, bigIntSafe: true,
      query: {
        advertiser_id: c.adv, search_field: "ADGROUP_ID", search_value: gid, start_time: myt(now - (d0 - 1) * 86_400_000), end_time: myt(now),
        comment_type: ["ALL"], sort_field: "CREATE_TIME", sort_type: "DESC", page: Math.max(1, Math.min(50, Math.round(page) || 1)), page_size: 50,
      },
    }));
  const list: any[] = Array.isArray(d?.comments) ? d.comments : Array.isArray(d?.list) ? d.list : [];
  return {
    total_page: num(d?.page_info?.total_page) || 1,
    comments: list.map((x) => ({
      comment_id: str(x?.comment_id), text: str(x?.content ?? x?.text).slice(0, 500),
      author: str(x?.user_name ?? x?.username ?? x?.nickname ?? x?.display_name) || null,
      created: x?.create_time ? str(x.create_time).slice(0, 16) : null, likes: num(x?.likes ?? x?.like_count), replies: num(x?.replies ?? x?.reply_count),
      hidden: /HIDDEN/i.test(str(x?.status ?? x?.comment_status)), pinned: x?.is_pinned === true || x?.is_top === true,
      type: str(x?.comment_type) || "COMMENT", ad_id: str(x?.ad_id), item_id: str(x?.tiktok_item_id ?? x?.item_id), ad_name: str(x?.ad_name) || null,
    })).filter((r) => ID_RX.test(r.comment_id) || c.demo),
  };
}

/** Identities that may reply (TikTok refuses BC_AUTH_TT for replies). */
export async function replyIdentities(bid: number, c: Ctx): Promise<ReplyIdentity[]> {
  const w = await wizardContext(bid, c.adv);
  return (w?.identities ?? []).filter((i) => i.identity_type === "TT_USER" || i.identity_type === ("CUSTOMIZED_USER" as string))
    .map((i) => ({ identity_id: i.identity_id, identity_type: i.identity_type, name: i.username ? `@${i.username}` : i.name }));
}

export async function listWords(bid: number, c: Ctx): Promise<string[]> {
  if (c.demo || !c.token) return ["scam", "tipu", "penipu"];
  const d = await withTtContext(bid, "ui", 20_000, () =>
    ttFetch("/blockedword/list/", { token: c.token!, bigIntSafe: true, query: { advertiser_id: c.adv, page_info: { page: 1, page_size: WORDS_MAX } } }));
  const list: any[] = Array.isArray(d?.blocked_words) ? d.blocked_words : Array.isArray(d?.list) ? d.list : [];
  return list.map((x) => (typeof x === "string" ? x : str(x?.bw_content ?? x?.content ?? x?.word))).map((s) => s.trim()).filter(Boolean);
}

export type CmPlan = {
  path: string; body: Record<string, unknown>; objectType: "comment" | "blocked_word"; action: string; objectId: string | null;
  objectName: string; before: Record<string, unknown> | null; after: Record<string, unknown>; warnings: string[];
};

export function planCommentStatus(c: Ctx, v: any): CmPlan {
  const hide = v?.operation === "HIDDEN";
  if (!hide && v?.operation !== "PUBLIC") throw new Error("Permintaan tidak sah.");
  const ids = [...new Set<string>((Array.isArray(v?.comment_ids) ? v.comment_ids : []).map(String))].filter((x) => ID_RX.test(x));
  if (!ids.length) throw new Error("Pilih sekurang-kurangnya satu komen.");
  if (ids.length > 50) throw new Error("Maksimum 50 komen sekali.");
  return {
    path: "/comment/status/update/", body: { advertiser_id: c.adv, comment_ids: ids, operation: hide ? "HIDDEN" : "PUBLIC" },
    objectType: "comment", action: "status", objectId: ids[0], objectName: String(v?.preview ?? "").slice(0, 80) || ids[0],
    before: { visibility: hide ? "Awam" : "Disembunyikan" }, after: { visibility: hide ? "Disembunyikan" : "Awam", comments: ids.length },
    warnings: hide ? ["Komen tersembunyi hanya dilihat oleh penulisnya. Boleh dipaparkan semula bila-bila masa."] : [],
  };
}

export async function planReply(bid: number, c: Ctx, v: any): Promise<CmPlan> {
  const text = String(v?.text ?? "").trim();
  if (!text) throw new Error("Tulis balasan dahulu.");
  if (text.length > REPLY_MAX) throw new Error("Balasan terlalu panjang (maksimum 150 aksara).");
  for (const k of ["comment_id", "ad_id", "item_id"]) if (!ID_RX.test(String(v?.[k] ?? ""))) throw new Error("Komen ini tidak boleh dibalas (ID tidak lengkap).");
  const ident = (await replyIdentities(bid, c)).find((i) => i.identity_id === String(v?.identity_id ?? "") && i.identity_type === String(v?.identity_type ?? ""));
  if (!ident) throw new Error("Pilih akaun TikTok yang boleh membalas (bukan akaun Business Center).");
  return {
    path: "/comment/post/", objectType: "comment", action: "reply", objectId: String(v.comment_id), objectName: String(v?.preview ?? "").slice(0, 80) || String(v.comment_id),
    body: { advertiser_id: c.adv, ad_id: String(v.ad_id), tiktok_item_id: String(v.item_id), comment_id: String(v.comment_id), comment_type: "REPLY", text, identity_type: ident.identity_type, identity_id: ident.identity_id },
    before: null, after: { reply_as: ident.name, text },
    warnings: ["Balasan dipaparkan secara awam di bawah iklan, atas nama akaun TikTok yang dipilih."],
  };
}

function cleanWords(raw: unknown): string[] {
  const words = [...new Set((Array.isArray(raw) ? raw : String(raw ?? "").split(/[,\n]/)).map((w) => String(w).trim()).filter(Boolean))];
  if (!words.length) throw new Error("Tulis sekurang-kurangnya satu perkataan.");
  if (words.some((w) => w.length > WORD_MAX_LEN)) throw new Error("Setiap perkataan maksimum 50 aksara.");
  if (words.some((w) => EMOJI.test(w))) throw new Error("Perkataan disekat tidak boleh mengandungi emoji.");
  return words;
}

export function planWordsAdd(c: Ctx, v: any, current: string[]): CmPlan {
  const have = new Set(current.map((w) => w.toLowerCase()));
  const words = cleanWords(v?.words).filter((w) => !have.has(w.toLowerCase()));
  if (!words.length) throw new Error("Semua perkataan ini sudah disekat.");
  if (current.length + words.length > WORDS_MAX) throw new Error("Had TikTok ialah 500 perkataan disekat bagi setiap akaun iklan.");
  return {
    path: "/blockedword/create/", body: { advertiser_id: c.adv, blocked_words: words }, objectType: "blocked_word", action: "create",
    objectId: null, objectName: words.slice(0, 5).join(", "), before: { words: current.length }, after: { words: current.length + words.length, add: words.join(", ") },
    warnings: ["Komen baharu yang mengandungi perkataan ini hanya dilihat oleh penulisnya."],
  };
}

export function planWordsDelete(c: Ctx, v: any, current: string[]): CmPlan {
  const have = new Map(current.map((w) => [w.toLowerCase(), w]));
  const words = cleanWords(v?.words).map((w) => have.get(w.toLowerCase())).filter((w): w is string => !!w);
  if (!words.length) throw new Error("Perkataan ini tiada dalam senarai disekat.");
  return {
    path: "/blockedword/delete/", body: { advertiser_id: c.adv, blocked_words: words }, objectType: "blocked_word", action: "delete",
    objectId: null, objectName: words.slice(0, 5).join(", "), before: { words: current.length }, after: { words: current.length - words.length, remove: words.join(", ") },
    warnings: ["Komen yang mengandungi perkataan ini akan dipaparkan secara awam semula."],
  };
}

/** Live only: blocked words are read back; comment writes report TikTok's answer as is. */
export async function verifyCm(tok: string, adv: string, p: CmPlan): Promise<unknown> {
  if (p.objectType !== "blocked_word") return { sent: true };
  const d = await ttFetch("/blockedword/list/", { token: tok, bigIntSafe: true, query: { advertiser_id: adv, page_info: { page: 1, page_size: WORDS_MAX } } });
  const list: any[] = Array.isArray(d?.blocked_words) ? d.blocked_words : Array.isArray(d?.list) ? d.list : [];
  const now = new Set(list.map((x) => (typeof x === "string" ? x : str(x?.bw_content ?? x?.content ?? x?.word)).trim().toLowerCase()));
  const words = (p.body.blocked_words as string[]) ?? [];
  return { words: now.size, ok: words.every((w) => (p.action === "create" ? now.has(w.toLowerCase()) : !now.has(w.toLowerCase()))) };
}

import { runWrite, writeGate, type Actor, type Gate } from "@/lib/adsWrite";
import { NO_SCOPE, getConn, smartAccounts, str } from "@/lib/adsSmart";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";

/**
 * Aset → Spark Ads (key asset-spark), AdRate "Spark Ads Authorization".
 *  - Guna Kod Kebenaran: the creator's Spark Ads codes (one per line, up to 200, duplicates dropped) applied to up to
 *    10 ad accounts. Each code × account pair is POST /tt_video/authorize/ through lib/adsWrite.ts (gate, dry run,
 *    audit). Before it, GET /tt_video/info/ (a read) checks the code and names the post, so a rehearsal still says
 *    whether each code is valid. The browser sends the pairs a few at a time; codes are never stored by us (the audit
 *    row drops every *auth_code* field).
 *  - Siaran Dibenarkan: GET /tt_video/list/ for one ad account (search by post ID or text). These posts are what the
 *    "Pengguna kod kebenaran (Spark Ads)" identity uses in Cipta Iklan.
 */

export const SPARK_LIMITS = { codes: 200, accounts: 10, chunk: 4, code_len: 300 } as const;
const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;

export type SparkPost = {
  item_id: string; text: string; type: "VIDEO" | "CAROUSEL" | null; cover: string | null; preview: string | null;
  duration: number | null; creator: string | null; username: string | null; avatar: string | null;
  status: string | null; auth_start: string | null; auth_end: string | null;
};
export type SparkResult = {
  i: number; advertiser_id: string; status: "success" | "dry_run" | "failed" | "blocked";
  item_id: string | null; text: string | null; error: string | null;
};

/** Lines → codes: trimmed, empty lines and duplicates dropped (first one kept). */
export function cleanCodes(raw: unknown): string[] {
  const lines = (Array.isArray(raw) ? raw.map(str) : str(raw).split(/\r?\n/)).map((s) => s.trim()).filter(Boolean);
  return [...new Set(lines)];
}
/** TikTok reads "+" in a code as a space unless it is sent as %2B. */
const enc = (code: string) => code.replace(/\+/g, "%2B");

async function token(bid: number): Promise<string> {
  const conn = await getConn(bid);
  if (!conn?.access_token_enc) throw new Error(NO_SCOPE);
  return decryptToken(conn.access_token_enc);
}
async function isDemo(bid: number) {
  return !!(await getConn(bid))?.demo;
}

export async function sparkMeta(bid: number): Promise<{ demo: boolean; gate: Gate; accounts: { advertiser_id: string; advertiser_name: string }[]; limits: typeof SPARK_LIMITS }> {
  const demo = await isDemo(bid);
  const accounts = (await smartAccounts(bid, demo)).map((a) => ({ advertiser_id: a.advertiser_id, advertiser_name: a.advertiser_name }));
  return { demo, gate: await writeGate(bid, "smart_plus", "aset:spark"), accounts, limits: SPARK_LIMITS };
}

async function ownAccount(bid: number, demo: boolean, adv: string) {
  if (!ADV_RX.test(adv)) throw new Error("Pilih akaun iklan.");
  const acc = (await smartAccounts(bid, demo)).find((a) => a.advertiser_id === adv);
  if (!acc) throw new Error("Akaun iklan ini bukan milik brand ini.");
  return acc;
}

const time = (v: unknown): string | null => {
  const s = str(v).trim();
  if (!s || s === "0") return null;
  if (/^\d{9,13}$/.test(s)) return new Date(Number(s) * (s.length > 10 ? 1 : 1000)).toISOString();
  return s;
};
const num = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const https = (v: unknown): string | null => (/^https:\/\//i.test(str(v)) ? str(v) : null);

/** One /tt_video/list/ or /tt_video/info/ row → our shape (fields read defensively: TikTok has renamed them before). */
function toPost(x: any): SparkPost | null {
  const it = x?.item_info ?? x ?? {};
  const v = x?.video_info ?? {};
  const u = x?.user_info ?? {};
  const a = x?.auth_info ?? {};
  const id = str(it.item_id ?? x?.item_id).trim();
  if (!id) return null;
  const type = str(it.item_type ?? x?.item_type).toUpperCase();
  return {
    item_id: id, text: str(it.text ?? it.title ?? ""), type: type === "CAROUSEL" ? "CAROUSEL" : type === "VIDEO" ? "VIDEO" : null,
    cover: https(v.poster_url ?? v.cover_url ?? it.cover_url), preview: https(v.preview_url ?? v.url),
    duration: num(v.duration), creator: str(u.tiktok_name ?? u.display_name ?? u.identity_name) || null,
    username: str(u.tiktok_username ?? u.username ?? u.unique_id) || null, avatar: https(u.profile_image ?? u.avatar_url ?? u.profile_image_url),
    status: str(a.ad_auth_status ?? a.auth_status) || null, auth_start: time(a.auth_start_time), auth_end: time(a.auth_end_time),
  };
}

/* ── Demo (BRD-REVIEW): sample posts, nothing reaches TikTok ─────────────────────────── */

const DEMO_TEXT = [
  "Cara jimat masa masak — siap 15 minit je! #resepimudah",
  "Testimoni pelanggan: kulit lebih cerah dalam 2 minggu ✨",
  "Unboxing set hadiah hujung tahun 🎁 #promosi",
];
function demoPosts(adv: string): SparkPost[] {
  const tail = adv.replace(/\D/g, "").slice(-4).padStart(4, "0");
  const end = new Date(Date.now() + 30 * 86400_000).toISOString();
  const start = new Date(Date.now() - 3 * 86400_000).toISOString();
  return DEMO_TEXT.map((text, i) => ({
    item_id: `74011${tail}0000000${i + 1}`.slice(0, 19), text, type: "VIDEO", cover: null, preview: null, duration: 18 + i * 7,
    creator: "Kreator Demo", username: "kreator.demo", avatar: null, status: "AUTHORIZED", auth_start: start, auth_end: end,
  }));
}
function demoCodePost(code: string): { item_id: string; text: string } {
  let h = 0;
  for (const c of code) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return { item_id: `7402${String(h).padStart(15, "0")}`.slice(0, 19), text: `Siaran demo (kod …${code.slice(-4)})` };
}

export async function sparkPosts(bid: number, adv: string, keyword: string, page: number): Promise<{ posts: SparkPost[]; total: number; page: number; page_size: number }> {
  const demo = await isDemo(bid);
  await ownAccount(bid, demo, adv);
  const kw = keyword.trim().slice(0, 500);
  const pg = Math.max(1, Math.min(200, Math.floor(page) || 1));
  if (demo) {
    const all = demoPosts(adv).filter((p) => !kw || p.item_id === kw || p.text.toLowerCase().includes(kw.toLowerCase()));
    return { posts: all, total: all.length, page: 1, page_size: 20 };
  }
  const tok = await token(bid);
  const d = await withTtContext(bid, "ui", 20_000, () =>
    ttFetch("/tt_video/list/", { token: tok, bigIntSafe: true, query: { advertiser_id: adv, page: pg, page_size: 20, ...(kw ? { keyword: kw } : {}) } }));
  const posts = (Array.isArray(d?.list) ? d.list : []).map(toPost).filter((p: SparkPost | null): p is SparkPost => !!p);
  return { posts, total: num(d?.page_info?.total_number) ?? posts.length, page: pg, page_size: 20 };
}

/** One click's share of the pairs (the browser sends SPARK_LIMITS.chunk at a time and shows the progress). */
export async function applySpark(bid: number, actor: Actor, rawPairs: unknown, rawOriginal: unknown): Promise<{ results: SparkResult[]; gate: Gate }> {
  const pairs = (Array.isArray(rawPairs) ? rawPairs : []).map((p: any) => ({ i: Math.floor(Number(p?.i)), code: str(p?.code).trim(), adv: str(p?.advertiser_id).trim() }));
  if (!pairs.length) throw new Error("Masukkan sekurang-kurangnya satu kod kebenaran.");
  if (pairs.length > SPARK_LIMITS.chunk) throw new Error("Permintaan tidak sah.");
  if (pairs.some((p) => !p.code || p.code.length > SPARK_LIMITS.code_len || /\s/.test(p.code) || !Number.isInteger(p.i) || p.i < 0)) throw new Error("Kod kebenaran tidak sah.");
  const original = str(rawOriginal).trim();
  if (original && (original.length > SPARK_LIMITS.code_len || /\s/.test(original))) throw new Error("Kod kebenaran siaran asal tidak sah.");
  const demo = await isDemo(bid);
  const accounts = new Map((await smartAccounts(bid, demo)).map((a) => [a.advertiser_id, a.advertiser_name]));
  if (pairs.some((p) => !accounts.has(p.adv))) throw new Error("Akaun iklan ini bukan milik brand ini.");
  const gate = await writeGate(bid, "smart_plus", "aset:spark");
  if (!gate.allowed) throw new Error(gate.reason ?? "Dikunci");
  const tok = demo ? "" : await token(bid);

  const results: SparkResult[] = [];
  for (const p of pairs) {
    // Read first: is the code valid, and which post is it? (A rehearsal answers this too.)
    let post: { item_id: string; text: string } | null = null;
    if (demo) post = demoCodePost(p.code);
    else {
      try {
        const d = await withTtContext(bid, "ui", 20_000, () =>
          ttFetch("/tt_video/info/", { token: tok, bigIntSafe: true, query: { advertiser_id: p.adv, auth_code: p.code } }));
        const x = toPost(Array.isArray(d?.list) ? d.list[0] : d);
        if (x) post = { item_id: x.item_id, text: x.text };
      } catch (e: any) {
        results.push({ i: p.i, advertiser_id: p.adv, status: "failed", item_id: null, text: null, error: String(e?.message || e).slice(0, 300) });
        continue;
      }
    }
    const w = await runWrite({
      bid, actor, platform: "smart_plus", advertiserId: p.adv, objectType: "spark_post", objectId: post?.item_id ?? null,
      objectName: post?.text ? post.text.slice(0, 120) : null, action: "authorize", before: null, after: { item_id: post?.item_id ?? null, account: accounts.get(p.adv) ?? p.adv },
      path: "/tt_video/authorize/",
      body: { advertiser_id: p.adv, auth_code: enc(p.code), ...(original ? { original_post_auth_code: enc(original) } : {}) },
    });
    const status: SparkResult["status"] = w.status === "ok" ? "success" : w.status === "dry_run" ? "dry_run" : w.status === "blocked" ? "blocked" : "failed";
    results.push({
      i: p.i, advertiser_id: p.adv, status, item_id: post?.item_id ?? null, text: post?.text ?? null,
      error: status === "failed" || status === "blocked" ? (w.message ?? "Gagal").slice(0, 300) : null,
    });
  }
  return { results, gate };
}

/**
 * Siaran Dibenarkan → Buang: POST /tt_video/unbind/ removes ONE authorized post from ONE ad account (usually after its
 * authorization expired or was revoked). TikTok cannot undo it — adding the post back needs a new Spark Ads code. The post
 * must be in this account's /tt_video/list/ (its item_id; a video_id is refused). Verify: the list searched by the id no
 * longer has it. Gated + audited by lib/adsWrite.ts like every write (key ttam:spark_post:unbind, closed until tested).
 */
export async function unbindSpark(bid: number, actor: Actor, adv: string, rawItem: unknown) {
  const itemId = str(rawItem).trim();
  if (!/^\d{10,25}$/.test(itemId)) throw new Error("ID siaran tidak sah.");
  const demo = await isDemo(bid);
  const acc = await ownAccount(bid, demo, adv);
  const found = (await sparkPosts(bid, adv, itemId, 1)).posts.find((x) => x.item_id === itemId);
  if (!found) throw new Error("Siaran ini tiada dalam senarai siaran dibenarkan akaun iklan ini.");
  return runWrite({
    bid, actor, platform: "smart_plus", advertiserId: adv, objectType: "spark_post", objectId: itemId,
    objectName: found.text ? found.text.slice(0, 120) : itemId, action: "unbind",
    before: { status: found.status, auth_end: found.auth_end, account: acc.advertiser_name }, after: { removed: true },
    warnings: ["Siaran ini dibuang daripada akaun iklan. Untuk guna semula, kreator perlu beri kod kebenaran Spark Ads yang baharu."],
    path: "/tt_video/unbind/", body: { advertiser_id: adv, item_id: itemId },
    verify: async (tok: string) => {
      const d = await ttFetch("/tt_video/list/", { token: tok, bigIntSafe: true, query: { advertiser_id: adv, page: 1, page_size: 20, keyword: itemId } });
      const still = (Array.isArray(d?.list) ? d.list : []).map(toPost).some((x: SparkPost | null) => x?.item_id === itemId);
      return { ok: !still, still_listed: still };
    },
  });
}
